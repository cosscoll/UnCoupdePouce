"""Optional, read-only Stripe sandbox price diagnostics for UCP administrators.

Set UCP_STRIPE_TEST_READ_KEY to a restricted sandbox key with Prices read access,
plus UCP_STRIPE_TEST_PRICE_ARTISAN, _BASE and _PROFILE. No account or payment data.
"""
import base64
from http.client import HTTPSConnection, HTTPException
import json
import os
import re
import ssl
import certifi
from subscriptions import INDIVIDUAL, BASE, UNIT

PRICES={'artisan':INDIVIDUAL, 'base':BASE, 'profile':UNIT}


def config():
    key=os.getenv('UCP_STRIPE_TEST_READ_KEY','')
    ids={k:os.getenv('UCP_STRIPE_TEST_PRICE_'+k.upper(),'') for k in PRICES}
    if not re.fullmatch(r'rk_test_[a-zA-Z0-9_]{12,256}',key):
        return None
    if len(set(ids.values()))!=len(ids) or not all(re.fullmatch(r'price_[A-Za-z0-9]{1,128}',x) for x in ids.values()):
        return None
    return key,ids


def retrieve(key,price):
    auth=base64.b64encode((key+':').encode()).decode()
    conn=HTTPSConnection('api.stripe.com',timeout=4,context=ssl.create_default_context(cafile=certifi.where()))
    try:
        conn.request('GET','/v1/prices/'+price,headers={'Authorization':'Basic '+auth,'Accept':'application/json'})
        response=conn.getresponse()
        if response.status!=200:
            return None
        raw=response.read(65537)
        return json.loads(raw) if len(raw)<=65536 else None
    finally:
        conn.close()


def match(obj,price,euros):
    if not isinstance(obj,dict) or obj.get('object')!='price' or obj.get('id')!=price:
        return 'unavailable'
    if obj.get('livemode') is not False or obj.get('active') is not True:
        return 'invalid'
    cycle=obj.get('recurring')
    if not isinstance(cycle,dict) or cycle.get('interval')!='month' or cycle.get('interval_count')!=1 or cycle.get('usage_type')!='licensed':
        return 'cycle'
    if (obj.get('currency')!='eur' or obj.get('unit_amount')!=euros*100
            or obj.get('billing_scheme')!='per_unit' or obj.get('transform_quantity') is not None
            or obj.get('tax_behavior')=='inclusive'):
        return 'amount'
    return 'matched'


def diagnose():
    cfg=config()
    if not cfg:
        return {'configured':False,'items':[]}
    key,ids=cfg
    items=[]
    for name,price in ids.items():
        try:
            status=match(retrieve(key,price),price,PRICES[name])
        except (OSError,ValueError,HTTPException,RecursionError):
            status='unavailable'
        items.append({'name':name,'expected_ht':PRICES[name],'status':status})
    return {'configured':True,'items':items}
