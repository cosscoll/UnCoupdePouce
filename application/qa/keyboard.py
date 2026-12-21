"""Authenticated R23 smoke checks, restricted to the disposable loopback server."""
from playwright.sync_api import sync_playwright, expect


def check(base, tokens):
    assert base.startswith('http://127.0.0.1:')
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for actor, space in [('Camille','particulier'),('Atelier','professionnel')]:
            context = browser.new_context(reduced_motion='reduce')
            context.add_cookies([dict(name='ucp_lab_sid',value=tokens[actor],url=base,httpOnly=True)])
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.set_default_timeout(10000)
            for width in [320,375,390,430,720,768,960,1024,1440]:
                page.set_viewport_size(dict(width=width,height=800))
                page.goto(base+'/'+space)
                page.locator('.home-priority button').first.wait_for()
                toggle=page.locator('#navigation-toggle')
                assert toggle.is_visible()==(width<=960), (space,width)
                if width<=960:
                    toggle.focus()
                    page.keyboard.press('Enter')
                    expect(toggle).to_have_attribute('aria-expanded','true')
                    page.keyboard.press('Tab')
                    expect(page.locator('#tabs button').first).to_be_focused()
                    page.keyboard.press('Escape')
                    expect(toggle).to_be_focused()
                    expect(toggle).to_have_attribute('aria-expanded','false')
                    page.keyboard.press('Enter')
                messages=page.get_by_role('button',name='Messages',exact=True).first
                messages.focus()
                page.keyboard.press('Enter')
                page.locator('.conversation-choice').first.wait_for()
                before=page.url
                assert before.endswith('#conversations')
                page.locator('.skip').focus()
                page.keyboard.press('Enter')
                expect(page.locator('#view h2').first).to_be_focused()
                assert page.url==before
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1'),(space,width)
                if width in (320,720,1440):
                    next_page=page.get_by_role('button',name='Suivant',exact=True)
                    next_page.focus()
                    page.keyboard.press('Enter')
                    expect(page.get_by_text('Page 2 sur 10',exact=True)).to_be_visible()
                    page.get_by_role('button',name='Précédent',exact=True).click()
                    page.locator('.conversation-choice').first.press('Enter')
                    expect(page.locator('.bubble')).to_have_count(40)
                    page.get_by_role('button',name='Afficher les messages précédents').press('Enter')
                    expect(page.locator('.bubble')).to_have_count(55)
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1'),(space,width,'chat')
                assert not errors,errors
                print('R23',space,width,'OK')
            context.close()
        browser.close()


def check_native_zoom(base, tokens):
    """Use Chromium's tab zoom on a disposable profile. No CSS or page scaling."""
    import json
    from pathlib import Path
    from tempfile import TemporaryDirectory

    assert base.startswith('http://127.0.0.1:')
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        ext = Path(tmp)/'zoom'
        ext.mkdir()
        (ext/'manifest.json').write_text(json.dumps({
            'manifest_version':3, 'name':'UCP loopback zoom test', 'version':'1.0',
            'host_permissions':['http://127.0.0.1/*'],
            'background':{'service_worker':'zoom.js'}
        }))
        (ext/'zoom.js').write_text("""
        globalThis.setTestZoom = async ({base, factor}) => {
          const tabs = await chrome.tabs.query({url: 'http://127.0.0.1/*'});
          const target = tabs.find(t => new URL(t.url).origin === base);
          if (!target) throw new Error('No matching loopback tab');
          await chrome.tabs.setZoom(target.id, factor);
          return await chrome.tabs.getZoom(target.id);
        };
        """)
        context = pw.chromium.launch_persistent_context(
            str(Path(tmp)/'profile'), channel='chromium', headless=True,
            no_viewport=True, reduced_motion='reduce',
            args=['--window-size=1440,1000',f'--disable-extensions-except={ext}',f'--load-extension={ext}'])
        try:
            worker=next((w for w in context.service_workers if w.url.startswith('chrome-extension://')),None)
            if worker is None:
                worker=context.wait_for_event('serviceworker',predicate=lambda w:w.url.startswith('chrome-extension://'),timeout=15000)
            page=context.pages[0] if context.pages else context.new_page()
            page.set_default_timeout(12000)
            errors=[]
            page.on('pageerror',lambda e: errors.append(str(e)))
            def zoom(factor):
                actual=worker.evaluate('args=>globalThis.setTestZoom(args)',dict(base=base,factor=factor))
                assert abs(actual-factor)<.001,actual
            def fits():
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1'),page.url
            for actor,space in [('Camille','particulier'),('Atelier','professionnel')]:
                page.goto('about:blank')
                context.clear_cookies()
                context.add_cookies([dict(name='ucp_lab_sid',value=tokens[actor],url=base,httpOnly=True)])
                page.goto(base+'/'+space)
                page.locator('.home-priority button').first.wait_for()
                zoom(1)
                width,dpr=page.evaluate('[innerWidth,devicePixelRatio]')
                zoom(2)
                page.wait_for_function('([w,d])=>Math.abs(innerWidth-w/2)<=2 && Math.abs(devicePixelRatio-2*d)<0.02',arg=[width,dpr])
                print('Chromium 200%',space,width,'->',page.evaluate('[innerWidth,innerHeight,devicePixelRatio]'))
                fits()
                toggle=page.locator('#navigation-toggle')
                toggle.press('Enter')
                page.locator('#tabs').get_by_role('button',name='Messages',exact=True).press('Enter')
                choice=page.locator('.conversation-choice').first
                choice.press('Enter')
                expect(page.locator('.bubble')).to_have_count(40)
                reply=page.locator('.thread-shortcuts .secondary')
                expect(reply).to_be_enabled()
                reply.press('Enter')
                editor=page.locator('.chat-compose textarea')
                expect(editor).to_be_focused()
                editor.fill('Texte à conserver')
                page.locator('.chat-help-actions').get_by_text('Retour aux échanges',exact=True).press('Enter')
                expect(choice).to_be_focused()
                choice.press('Enter')
                expect(page.locator('.chat h3').first).to_be_focused()
                expect(editor).to_have_value('Texte à conserver')
                fits()
                zoom(1)
                page.wait_for_function('w=>Math.abs(innerWidth-w)<=2',arg=width)
                expect(editor).to_have_value('Texte à conserver')
                assert not errors,errors
                print('R23 native zoom and draft',space,'OK')
        finally:
            context.close()
