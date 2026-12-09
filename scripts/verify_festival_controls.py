"""Test an installed extension against a focused lecture tab, using the public sample."""
import argparse
from base64 import b64encode
import json
from pathlib import Path

from playwright.sync_api import expect
from starlette.responses import HTMLResponse
from starlette.routing import Route
import verify_extensions_browser as browser
from verify_extensions_browser import student_control, hold_voice_command, open_typed_command
from verify_reaudit_fixes import Complete, open_lesson, request


def exercise(guardian, student, output):
    from app import local_access, main
    # Follow the same controls a keyboard-only booth operator uses.
    guardian.bring_to_front()
    def tab_to(control):
        for _ in range(220):
            if control.evaluate('element=>element===document.activeElement'):
                return
            guardian.keyboard.press('Tab')
        raise AssertionError('Cannot reach '+str(control))
    student_fields=guardian.locator('#student-form')
    if not student_fields.is_visible():
        student_control(guardian, student_fields)
    for field,value in [('name','부스 학생'),('username','festival_student'),('password','booth-test-only-35')]:
        tab_to(student_fields.locator('[name='+field+']'))
        guardian.keyboard.insert_text(value)
    tab_to(student_fields.locator('button'))
    guardian.keyboard.press('Enter')
    expect(guardian.locator('#student-choice option')).to_have_count(2)
    choice=guardian.locator('#student-choice')
    tab_to(choice)
    # Send committed Korean key text to Chromium's native select type-ahead.
    cdp=guardian.context.new_cdp_session(guardian)
    def type_initial(initial):
        cdp.send('Input.dispatchKeyEvent',dict(type='keyDown',key=initial,text=initial,unmodifiedText=initial))
        cdp.send('Input.dispatchKeyEvent',dict(type='keyUp',key=initial))
    type_initial('부')
    expect(choice.locator('option:checked')).to_contain_text('부스 학생')
    sample=guardian.locator('#assign-form [name=sample]')
    tab_to(sample)
    type_initial('판')
    expect(sample).to_have_value('accessibility')
    cdp.detach()
    tab_to(guardian.locator('#assign-submit'))
    guardian.keyboard.press('Enter')
    expect(guardian.locator('#lectures')).to_contain_text('판서 차이·부분 보류 시연 샘플')
    lesson = request(student, '/local/lectures')[0]['id']
    origin = student.evaluate("async () => (await import('./config.js')).SERVER")
    source = origin + '/fixture-festival-player'
    encoded = b64encode((browser.ROOT / 'samples/accessibility-demo.mp4').read_bytes()).decode()
    markup = '<html lang="ko"><title>시연 강의</title><body tabindex="-1"><video muted loop src="data:video/mp4;base64,' + encoded + '"></video><input aria-label="검색"></body></html>'
    main.app.router.routes.insert(0, Route('/fixture-festival-player', lambda req: HTMLResponse(markup)))
    with local_access.db() as db:
        db.execute('UPDATE lectures SET playback=? WHERE id=?', (json.dumps({'kind':'direct','normalized_url':source}), lesson))
    open_lesson(student, lesson)
    student_control(student, '#access-mode').select_option('silent')
    student_control(student, '#voice-consent').check()
    # Only the speech service is simulated. Timing, focus, ports, media, popup and keys are real.
    student.evaluate("""() => {
      window.recStarts=0;
      window.SpeechRecognition=class {
        start(){window.recStarts++;this.onstart?.();}
        stop(){const r=Object.assign([{transcript:'현재 상태'}],{isFinal:true});
          this.onresult?.({results:[r]});this.onend?.();}
        abort(){}
      };
    }""")
    with student.context.expect_page() as opened:
        student_control(student, '#open-original').click()
    player = opened.value
    expect(student.locator('#connection')).to_contain_text('원본 강의 탭을 연결했습니다')
    expect(student.locator('#open-original')).not_to_have_attribute('aria-busy','true')
    player.bring_to_front()
    player.locator('input').fill('단어')
    player.keyboard.press('Space')
    expect(player.locator('input')).to_have_value('단어 ')
    player.locator('body').focus()
    player.evaluate("""() => {window.plays=0;document.querySelector('video').onplay=()=>plays++;}""")
    with student.context.expect_page(timeout=8000) as popup:
        for _ in range(3):
            player.keyboard.press('Space')
    text_entry = popup.value
    expect(text_entry.get_by_role('textbox')).to_be_focused()
    assert player.evaluate('window.plays') == 0
    text_entry.get_by_role('textbox').fill('현재 상태')
    # Submission closes this popup during keydown; release on the surviving page.
    text_entry.keyboard.down('Enter')
    expect(student.locator('#status')).to_contain_text('새 명령 대기')
    player.keyboard.up('Enter')
    player.bring_to_front()
    player.locator('body').focus()
    player.keyboard.down('Space')
    student.wait_for_function('()=>window.recStarts===1',timeout=6500)
    assert student.evaluate('window.recStarts')==1
    player.keyboard.up('Space')
    expect(student.locator('#status')).to_contain_text('새 명령 대기')
    assert player.evaluate('window.plays') == 0
    student.bring_to_front()
    student_control(student, '#disconnect').click()
    player.bring_to_front()
    player.evaluate("""() => {window.native=false;document.addEventListener('keydown',e=>{window.native=!e.defaultPrevented},{once:true})}""")
    player.keyboard.press('Space')
    assert player.evaluate('window.native')
    # Exercise first-time permission return. Browser permission and recognizer are controlled.
    student.bring_to_front()
    student_control(student, '#voice-consent').uncheck()
    student.evaluate("""() => {
      navigator.mediaDevices.getUserMedia=async()=>({getTracks:()=>[]});
      window.SpeechRecognition=class {
        start(){window.testRecognizer=this;this.onstart?.();}
        stop(){const interim=Object.assign([{transcript:'영상 재생'}],{isFinal:false});
          this.onresult?.({results:[interim]});this.onend?.();}
        abort(){window.testRecognizer=null;}
      };
    }""")
    expect(student.locator('#voice,#type-command')).to_have_count(0)
    hold_voice_command(student)
    expect(student.locator('#voice-permission-dialog')).to_be_visible()
    student.keyboard.up('Space')
    student.locator('#allow-voice').click()
    expect(student.locator('#status')).to_contain_text('마이크를 허용했습니다')
    assert not student.evaluate('Boolean(window.testRecognizer)')
    hold_voice_command(student)
    student.keyboard.up('Space')
    expect(student.locator('#dialog-help')).to_contain_text('인식된 명령이 없습니다')
    student.keyboard.press('Escape')
    hold_voice_command(student)
    student.evaluate("window.testRecognizer.onerror({error:'network'})")
    student.keyboard.up('Space')
    expect(student.locator('#dialog-help')).to_contain_text('음성 서비스에 연결하지 못했습니다')
    expect(student.locator('#text-command')).to_be_focused()
    student.keyboard.press('Escape')
    open_typed_command(student)
    student.keyboard.press('Escape')
    expect(student.locator('#stop')).to_be_focused()
    student_control(student,'#space-enabled').uncheck()
    student.keyboard.press('Alt+Enter')
    expect(student.locator('#text-command')).to_be_focused()
    student.keyboard.press('Escape')
    expect(student.locator('#space-enabled')).to_be_focused()
    for target in ['#material','#review']:
        content=student_control(student,target)
        expect(content).to_be_visible()
        expect(student.locator('#student-menu')).to_be_hidden()
        page_id=content.evaluate("e=>e.closest('section').id")
        opener=student.locator(f'button[aria-controls="{page_id}"]')
        student.locator('#student-work > .screen-back').press('Enter')
        expect(opener).to_be_focused()
        expect(content).to_be_hidden()
    student_control(guardian, '#assign-submit')
    while guardian.locator('#guardian-work > .screen-back').is_visible():
        guardian.locator('#guardian-work > .screen-back').press('Enter')
    browser.check_layout(guardian,'festival-guardian-menu',output)
    browser.check_layout(student,'festival-find',output)
    print('PASS keyboard guardian creation/assignment, first microphone consent, interim and network fallback')
    print('PASS focused lecture: native input, triple Space and typed submission, hold/release, no playback, disconnect')
    raise Complete()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    try:
        browser.main(exercise, phase='festival-controls', output=args.output)
    except Complete:
        pass
