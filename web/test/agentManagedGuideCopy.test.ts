import {expect,it} from 'vitest';
import {translate} from '../src/i18n/index.js';
import en from '../src/i18n/en.js';
import zh from '../src/i18n/zh.js';
import ja from '../src/i18n/ja.js';
import ko from '../src/i18n/ko.js';
import zhTW from '../src/i18n/zh-TW.js';
it.each([en,zh,ja,ko,zhTW])('keeps shared managed guide and runtime errors neutral across locales and fallbacks',locale=>{
 for(const key of Object.keys(en).filter(key=>key.startsWith('chat.managedGuide.'))){
  const copy=translate(locale,en,key);expect(copy).not.toMatch(/Codex|Claude|App Server/);expect(copy).not.toBe(key);
 }
 for(const key of ['project.agent.runtimeReadFailed','project.agent.startUnconfirmed'])expect(translate(locale,en,key)).not.toBe(key);
 expect(en['project.agent.runtimeReadFailed']).not.toMatch(/[\u4e00-\u9fff]/);
});
