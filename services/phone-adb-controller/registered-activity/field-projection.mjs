export function projectFields(value,parts) {
  if(!parts||!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(v=>projectFields(v,parts));
  const fields=new Map();
  for(const [key,...rest] of parts) {
    if(!Object.hasOwn(value,key))continue;
    if(!fields.has(key))fields.set(key,[]);
    fields.get(key).push(rest);
  }
  return Object.fromEntries([...fields].map(([key,tails])=>[key,tails.some(p=>!p.length)?value[key]:projectFields(value[key],tails)]));
}
