"""Private on-demand beta digest. Only generic topic counts leave the inbox."""
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import format_datetime
from typing import Literal
from zoneinfo import ZoneInfo
from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field, model_validator

LABELS={'projects':'Chantiers et candidatures','messages':'Messagerie','support':'Assistance','account':'Compte et accès'}
PARIS=ZoneInfo('Europe/Paris')


class Digest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    topics:list[Literal['projects','messages','support','account']]=Field(min_length=1,max_length=4)
    period:Literal['day','week','all']='week'

    @model_validator(mode='after')
    def distinct(self):
        if len(set(self.topics))!=len(self.topics):raise ValueError('Sujet en double.')
        return self


def install(m):
    @m.app.post('/api/notifications/digest')
    def digest(body:Digest,user=Depends(m.get_user)):
        now=datetime.now(timezone.utc).replace(microsecond=0)
        period={'day':'Dernières 24 heures','week':'7 derniers jours','all':'Toutes les dates'}[body.period]
        args=[user['id'],now.isoformat()]
        sql='SELECT event_type,COUNT(*) AS n FROM notifications WHERE recipient_id=? AND read_at IS NULL AND created_at<=?'
        if body.period!='all':
            sql+=' AND created_at>=?'
            args.append((now-timedelta(days=1 if body.period=='day' else 7)).isoformat())
        with m.authenticated_db(user) as c:
            counts={r['event_type']:r['n'] for r in c.execute(sql+' GROUP BY event_type',tuple(args))}
            address=c.execute('SELECT email FROM users WHERE id=?',(user['id'],)).fetchone()[0]
        if not address.lower().endswith(('.test','.example','.invalid')):
            address='compte@ucp.invalid'
        groups=[dict(topic=k,label=label,count=sum(counts.get(t,0) for t in m.NOTICE_TOPICS[k]))
                for k,label in LABELS.items() if k in body.topics]
        total=sum(g['count'] for g in groups)
        subject='UCP · '+('1 notification non lue' if total==1 else f'{total} notifications non lues')
        lines=['Votre activité sur Un Coup de Pouce',period+' · '+now.astimezone(PARIS).strftime('%d/%m/%Y à %H h %M')+' (Paris)','']
        lines.extend(f"{g['label']} — {g['count']}" for g in groups)
        lines+=['','Ouvrez UCP puis Notifications pour consulter les détails.','Bêta privée · simulation sans envoi.']
        message=EmailMessage(policy=SMTP)
        message['From']='Un Coup de Pouce <notifications@ucp.invalid>'
        message['To']=address
        message['Subject']=subject
        message['Date']=format_datetime(now)
        message.set_content('\n'.join(lines),charset='utf-8',cte='quoted-printable')
        return dict(total=total,groups=groups,subject=subject,body='\n'.join(lines),recipient=address,
                    eml=message.as_bytes().decode('ascii'),sent=False)
