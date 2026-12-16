"""Read-only foreground signal. No device addresses, message bodies or external sends."""
from datetime import datetime, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo
import json
import secrets

from fastapi import Depends, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

PARIS=ZoneInfo('Europe/Paris')
Topic=Literal['messages','projects','support','account']
Clock=Annotated[str,Field(pattern=r'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')]


class Preferences(BaseModel):
    model_config=ConfigDict(extra='forbid')
    topics:list[Topic]=Field(max_length=4)
    start:Clock|None=None
    end:Clock|None=None
    revision:str=Field(max_length=32)

    @model_validator(mode='after')
    def coherent(self):
        if len(set(self.topics))!=len(self.topics):raise ValueError('Sujet en double.')
        if (self.start is None)!=(self.end is None) or self.start and self.start==self.end:
            raise ValueError('Indiquez deux horaires différents pour la plage silencieuse.')
        return self


def preferences(c,uid):
    row=c.execute('SELECT payload FROM notification_signal_preferences WHERE user_id=?',(uid,)).fetchone()
    if row:return json.loads(row['payload'])
    return dict(topics=['messages','projects','support','account'],start=None,end=None,revision='')


def quiet(pref,stamp):
    start,end=pref['start'],pref['end']
    if not start:return False
    clock=stamp.astimezone(PARIS).strftime('%H:%M')
    return start<=clock<end if start<end else clock>=start or clock<end


def install(m):
    with m.connect() as c:
        c.executescript('''CREATE TABLE IF NOT EXISTS notification_signal_preferences(
            user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,payload TEXT NOT NULL);''')
    subjects={event:key for key,events in m.NOTICE_TOPICS.items() for event in events}

    @m.app.put('/api/account/notification-signal')
    def change(body:Preferences,user=Depends(m.get_user)):
        with m.authenticated_db(user,write=True) as c:
            if preferences(c,user['id'])['revision']!=body.revision:
                m.error(409,'Réglages modifiés ailleurs. Actualisez vos notifications.')
            saved=body.model_dump() | {'revision':secrets.token_hex(16)}
            c.execute('''INSERT INTO notification_signal_preferences(user_id,payload) VALUES(?,?)
                      ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload''',(user['id'],json.dumps(saved)))
            return saved

    @m.app.get('/api/notification-signal')
    def signal(after:Annotated[int|None,Query(ge=0,le=9223372036854775807)]=None,
               revision:Annotated[str,Query(max_length=32)]='',user=Depends(m.get_user)):
        uid=user['id']
        with m.authenticated_db(user,write=False) as c:
            pref=preferences(c,uid)
            last=c.execute('SELECT COALESCE(MAX(id),0) FROM notifications WHERE recipient_id=?',(uid,)).fetchone()[0]
            muted=quiet(pref,datetime.now(timezone.utc))
            fresh=False
            if after is not None and after<last and revision==pref['revision'] and not muted and pref['topics']:
                rows=c.execute('''SELECT event_type,created_at FROM notifications WHERE recipient_id=? AND read_at IS NULL
                                 AND id>? AND id<=? ORDER BY id DESC''',(uid,after,last))
                for row in rows:
                    if subjects.get(row['event_type']) not in pref['topics']:continue
                    try:stamp=datetime.fromisoformat(row['created_at'])
                    except (ValueError,TypeError):continue
                    if stamp.tzinfo and not quiet(pref,stamp):
                        fresh=True
                        break
            return dict(owner=uid,latest=last,settings=pref,muted=muted,fresh=fresh,**m.notification_counts(c,uid,None))
