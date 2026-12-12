import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {DESKTOP_PACKAGES_PYTHON} from '../desktop-packages-parser.mjs';

const launcher='com.hihonor.android.launcher',news='com.ss.android.article.news';
// 本次实机层级与坐标；省略正文、个人图标和无关属性。
const hosted=`<hierarchy><node class="android.widget.FrameLayout" package="${launcher}" bounds="[0,0][1200,2664]"><node class="com.hihonor.uikit.hwscrollview.widget.HwScrollView" package="${launcher}" resource-id="${launcher}:id/workspace" bounds="[0,0][1200,2664]"><node class="android.view.ViewGroup" package="${launcher}" resource-id="${launcher}:id/workspace_screen" bounds="[0,0][1200,2241]"><node class="android.appwidget.AppWidgetHostView" package="${launcher}" bounds="[40,1877][320,2209]"><node class="android.widget.RelativeLayout" package="${news}" bounds="[78,1915][281,2170]"><node class="android.widget.TextView" package="${news}" bounds="[101,2107][257,2163]"/></node></node></node></node></node></hierarchy>`;
function packages(xml){
 const result=spawnSync('/usr/bin/python3',['-I','-S','-c',DESKTOP_PACKAGES_PYTHON,launcher],{input:xml,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
test('荣耀工作区托管新闻 widget 只返回桌面包',()=>{
 assert.deepEqual(packages(hosted),[launcher]);
});
for(const [name,xml] of [
 ['独立头条窗口',`<hierarchy><node package="${launcher}"/><node package="${news}"/></hierarchy>`],
 ['有效widget旁的头条覆盖窗口',hosted.replace('</hierarchy>',`<node package="${news}" bounds="[0,0][1200,2664]"/></hierarchy>`)],
 ['伪造widget类名',hosted.replace('android.appwidget.AppWidgetHostView','android.widget.FrameLayout')],
 ['缺工作区锚',hosted.replace(':id/workspace_screen',':id/other')],
 ['缺workspace锚',hosted.replace(':id/workspace"',':id/other"')],
 ['伪造外部host',hosted.replace(`class="android.appwidget.AppWidgetHostView" package="${launcher}"`,`class="android.appwidget.AppWidgetHostView" package="${news}"`)],
 ['越出host边界',hosted.replace('[101,2107][257,2163]','[0,0][1200,2664]')],
 ['缺host边界',hosted.replace(' bounds="[40,1877][320,2209]"','')],
 ['抖音伪装成widget',hosted.replaceAll(news,'com.ss.android.ugc.aweme')],
 ['未证第三方widget',hosted.replaceAll(news,'com.other.widget')],
 ['另一launcher借用例外',hosted.replaceAll(launcher,'com.other.launcher')],
 ['news子树中的抖音',hosted.replace('<node class="android.widget.TextView" package="'+news+'"','<node class="android.widget.TextView" package="com.ss.android.ugc.aweme"')],
 ['news子树中的未知包',hosted.replace('<node class="android.widget.TextView" package="'+news+'"','<node class="android.widget.TextView" package="com.other.widget"')],
 ['头条包名后缀',hosted.replaceAll(news,news+'.evil')],
 ['host越出工作区',hosted.replace('[40,1877][320,2209]','[40,1877][320,2400]')],
 ['screen越出workspace',hosted.replace('[0,0][1200,2241]','[0,0][1200,2800]')],
 ['root不属于launcher',hosted.replace(`class="android.widget.FrameLayout" package="${launcher}"`,`class="android.widget.FrameLayout" package="${news}"`)],
])test('托管 widget 的伪造及外部窗口保留外部包：'+name,()=>{
 const actual=packages(xml);assert.ok(actual.some(item=>item!==launcher),JSON.stringify(actual));
});
