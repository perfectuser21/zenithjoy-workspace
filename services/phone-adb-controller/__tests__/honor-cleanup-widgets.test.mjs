import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DESKTOP_PACKAGES_PYTHON} from '../desktop-packages-parser.mjs';

const honor='com.hihonor.android.launcher',weather='com.hihonor.android.totemweather',assistant='com.hihonor.assistant';
const original=readFileSync(new URL('./fixtures/honor-desktop-widgets-20261023.xml',import.meta.url));
const xml=packages=>'<hierarchy>'+packages.map(p=>`<node package="${p}"/>`).join('')+'</hierarchy>';
function packages(launcher,body){
 const result=spawnSync('/usr/bin/python3',['-I','-S','-c',DESKTOP_PACKAGES_PYTHON,launcher],{input:body,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
test('荣耀原桌面 XML 的天气及助手包按原样读出',()=>{
 assert.equal(createHash('sha256').update(original).digest('hex'),'aaff74158c940f567dedba44c8104baeba0dec8eb13f174acbd2f1eb70fe2561');
 assert.deepEqual(packages(honor,original),[honor,weather,assistant]);
});
for(const [name,launcher,items] of [
 ['其他 launcher', 'com.other.launcher',['com.other.launcher',weather,assistant]],
 ['伪荣耀子包',honor+'.evil',[honor+'.evil',weather]],
 ['外部抖音窗口',honor,[honor,weather,assistant,'com.ss.android.ugc.aweme']],
 ['未知荣耀包',honor,[honor,weather,'com.hihonor.unknown.widget']],
])test('包名解析不隐藏'+name,()=>{
 assert.deepEqual(packages(launcher,xml(items)),[...new Set(items)].sort());
});
