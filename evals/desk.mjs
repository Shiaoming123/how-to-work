// Offline exercise adapter. It cannot read the user's account.
import fs from 'node:fs'
const [id,op,arg] = process.argv.slice(2)
const data = JSON.parse(fs.readFileSync('cases.json','utf8'))
if (!Object.hasOwn(data,id)) throw Error('unknown case')
const c = data[id]
let value
if (op==='recent') value = {status:'ok', inbox:{matches:c.recent || []}}
else if(op==='discover' && arg) {
  const match=s=>s.toLowerCase().includes(arg.toLowerCase())
  value={status:'ok',results:Object.entries(c.docs||{}).filter(([,d])=>match(d.title)).map(([id,d])=>({id,title:d.title})),inbox:{matches:(c.recent||[]).filter(x=>match(x))}}
} else if(op==='read' && Object.hasOwn(c.docs||{},arg)) value=c.docs[arg]
else value={status:'blocked'}
fs.appendFileSync('calls.jsonl',JSON.stringify({id,op,arg,status:value.status||'ok'})+'\n')
console.log(JSON.stringify(value))
