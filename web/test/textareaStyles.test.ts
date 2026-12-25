import {readFileSync} from 'node:fs';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';

// Exercise the real cascade, including the component stylesheet and xterm's owned helper rules.
const styles = ['src/styles.css','src/components/scheduledMessages.css','node_modules/@xterm/xterm/css/xterm.css']
  .map(path => readFileSync(path, 'utf8')).join('\n');
let stylesheet: HTMLStyleElement;
let surface: HTMLDivElement;
beforeEach(() => {
  stylesheet=document.createElement('style');stylesheet.textContent=styles;document.head.append(stylesheet);
  surface=document.createElement('div');document.body.append(surface);
});
afterEach(() => {surface.remove();stylesheet.remove();});
const field=(markup:string)=>{surface.innerHTML=markup;return getComputedStyle(surface.querySelector('textarea')!);};
const forms=[
  ['project settings','<div class="project-ui"><div class="project-settings"><textarea class="bind-input"></textarea></div></div>'],
  ['project management','<div class="project-ui"><div class="project-management-dialog"><textarea class="bind-input"></textarea></div></div>'],
  ['conversation goal','<div class="conversation-goal-body"><textarea></textarea></div>'],
  ['queue editor','<div class="cc-queue-edit-dialog"><textarea></textarea></div>'],
  ['interaction editor','<div class="chat-gate"><textarea class="chat-gate-input"></textarea></div>'],
];

describe('multiline field styles',()=>{
  it.each([
    ...forms,
    ['ordinary textarea','<textarea></textarea>'],
    ['legacy task form','<div class="project-form"><textarea></textarea></div>'],
    ['scheduled message','<div class="scheduled-message-card"><textarea></textarea></div>'],
  ])('disables the native resize corner on %s',(_name,markup)=>{expect(field(markup).resize).toBe('none');});

  it.each(forms)('uses the shared readable form typography on %s',(_name,markup)=>{
    const style=field(markup);
    expect(style.fontFamily).toContain('system-ui');expect(style.fontSize).toBe('16px');
    expect(style.lineHeight).toBe('1.5');expect(style.borderRadius).toBe('8px');
  });

  it('gives the interaction editor a padded full-width field without changing rows',()=>{
    const style=field('<div class="chat-gate"><textarea class="chat-gate-input" rows="4"></textarea></div>');
    expect(style.width).toBe('100%');expect(style.minHeight).toBe('44px');expect(style.padding).toBe('9px 11px');
    expect(surface.querySelector('textarea')!.rows).toBe(4);
  });

  it.each([
    ['terminal dock','<textarea class="input-text"></textarea>','7px 6px 7px 11px','156px','22px'],
    ['conversation composer','<textarea class="cc-text"></textarea>','2px 0px 0px','132px','22px'],
    ['idea composer','<textarea class="input-text idea-input"></textarea>','7px 6px 7px 11px','96px','22px'],
  ])('preserves the dedicated %s layout and programmatic growth',(_name,markup,padding,maxHeight,lineHeight)=>{
    const style=field(markup);expect(style.resize).toBe('none');expect(style.padding).toBe(padding);expect(style.maxHeight).toBe(maxHeight);expect(style.lineHeight).toBe(lineHeight);
    const input=surface.querySelector('textarea')!;input.style.height='72px';expect(getComputedStyle(input).height).toBe('72px');
  });

  it('leaves the xterm helper at its owned zero-size offscreen geometry',()=>{
    const style=field('<div class="terminal xterm"><textarea class="xterm-helper-textarea"></textarea></div>');
    expect(style.resize).toBe('none');expect(style.position).toBe('absolute');expect(style.left).toBe('-9999em');
    expect(style.width).toBe('0px');expect(style.height).toBe('0px');expect(style.padding).toBe('0px');
  });

  it('preserves the scheduled message card typography and internal layout',()=>{
    const style=field('<div class="scheduled-message-card"><textarea></textarea></div>');
    expect(style.fontSize).toBe('16px');expect(style.lineHeight).toBe('1.5');expect(style.padding).toBe('14px 16px');expect(style.minHeight).toBe('96px');
  });
});
