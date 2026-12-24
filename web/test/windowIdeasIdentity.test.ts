import {afterEach,expect,it} from 'vitest';
import {tmuxIdeaKey, renameTmuxIdeas} from '../src/features/ideas/windowIdentity.js';
import {getIdeas,setIdeas} from '../src/storage.js';

afterEach(() => localStorage.clear());

it('isolates like-named tmux windows through reorder, rename and closing the other window', () => {
  const a={id:'@2',name:'dev'}, b={id:'@10',name:'dev'};
  const original=[{id:'a',text:'old'}], second=[{id:'b',text:'second'}];
  setIdeas('s','dev',original);
  expect(tmuxIdeaKey('s',a,[b,a])).toBe('dev');
  const key=tmuxIdeaKey('s',b,[a,b]);
  expect(key).not.toBe('dev');
  setIdeas('s',key,second);
  expect(tmuxIdeaKey('s',b,[b])).toBe(key);
  renameTmuxIdeas('s',b,'test',[a,{...b,name:'test'}]);
  expect(getIdeas('s','dev')).toEqual(original);
  expect(getIdeas('s','test')).toEqual(second);
});

it('keeps both idea lists when renaming into an existing window name', () => {
  const a={id:'@1',name:'one'}, b={id:'@2',name:'two'};
  setIdeas('s','one',[{id:'a',text:'a'}]);
  setIdeas('s','two',[{id:'b',text:'b'}]);
  const windows=[{...a,name:'two'},b];
  renameTmuxIdeas('s',a,'two',windows);
  expect(windows.map(w=>getIdeas('s',tmuxIdeaKey('s',w,windows))[0]?.text)).toEqual(['a','b']);
});
