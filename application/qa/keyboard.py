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
            for width in [320,375,390,430,768,1024,1440]:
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
                assert not errors,errors
                print('R23',space,width,'OK')
            context.close()
        browser.close()
