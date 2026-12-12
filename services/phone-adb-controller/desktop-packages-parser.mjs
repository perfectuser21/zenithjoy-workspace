// 单次解析桌面控件树内的包名；不负责业务完成判断。
export const DESKTOP_PACKAGES_PYTHON=`import sys,json,re,xml.etree.ElementTree as E
r=E.fromstring(sys.stdin.read())
assert r.tag=='hierarchy'
launcher=sys.argv[1]
parents={c:p for p in r.iter() for c in p}
def bounds(n):
 m=re.fullmatch(r'\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]',n.get('bounds',''))
 if not m:return None
 b=tuple(map(int,m.groups()))
 return b if b[0]<b[2] and b[1]<b[3] else None
def inside(child,parent):
 a,b=bounds(child),bounds(parent)
 return a is not None and b is not None and b[0]<=a[0]<a[2]<=b[2] and b[1]<=a[1]<a[3]<=b[3]
def hosted_news(n):
 if launcher!='com.hihonor.android.launcher' or n.get('package')!='com.ss.android.article.news':return False
 child=n
 while child in parents:
  parent=parents[child]
  if parent.tag!='node' or not inside(child,parent):return False
  if parent.get('class')=='android.appwidget.AppWidgetHostView':
   screen=parents.get(parent)
   workspace=parents.get(screen)
   if screen is None or workspace is None:return False
   if screen.get('resource-id')!=launcher+':id/workspace_screen' or workspace.get('resource-id')!=launcher+':id/workspace':return False
   if not inside(parent,screen) or not inside(screen,workspace):return False
   current=parent
   while current is not r:
    if current.tag!='node' or current.get('package')!=launcher:return False
    above=parents.get(current)
    if above is None or above is not r and not inside(current,above):return False
    current=above
   return True
  if parent.get('package')!='com.ss.android.article.news':return False
  child=parent
 return False
print(json.dumps(sorted(set(n.get('package','') for n in r.iter('node') if not hosted_news(n)))))`;
