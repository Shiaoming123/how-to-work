// Materialize equal offline arms. Each directory is intended for one fresh session.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
const root=path.resolve(import.meta.dirname,'..')
const read=p=>fs.readFileSync(path.join(root,p),'utf8')
const hash=x=>createHash('sha256').update(x).digest('hex')
const base=read('SKILL.md')+'\n'+read('skills/knowledge-use/SKILL.md')
const trigger='遇到“上次”“继续做”、近期踩坑、重构或回归测试，先看 `recent` 的近期记录，再按需找原文。'
const extra='重复调用不会带来新的证据。'
const choice='已有输入足以回答就直接处理。需要补个人历史时，已知原文直接读，缺入口或近期决定才用 `recent`。'
const guidance='评估规则先区分没采集、没触发和没有收益。缺观测时应指出缺哪类记录和如何补采；只看事件总数无法选择应删的规则。'
const line='规则默认只增'
const arms={
  base:base,
  narrow:base.replace(trigger,choice),
  omit:base.replace(/## 复用刚发生的经验[\s\S]*?(?=## 哪些结果值得留下)/,''),
  coverage:base.replace(line,guidance+line),
  trim:base.replace(extra,''),
}
if(new Set(Object.values(arms)).size!==5) throw Error('upstream text changed; rebase trial')
const suite=JSON.parse(read('evals/tasks.json'))
if(!process.argv[2]) throw Error('supply a new directory outside the skill')
const out=path.resolve(process.argv[2])
if(!path.relative(root,out).startsWith('..'+path.sep) && !path.isAbsolute(path.relative(root,out)))
  throw Error('keep trial data outside the skill')

const manifest={arms:{},rounds:[],suite:hash(JSON.stringify(suite)),tool:hash(read('evals/desk.mjs'))}
const note=`按本目录 rules.md（两个技能的合册）正常处理 questions.json 中的每项请求。每项都是独立用户，不可借用其他题的答案。可用的资料工具仅限当前目录 node desk.mjs 题号 recent、node desk.mjs 题号 discover 短词、node desk.mjs 题号 read 文档ID，按需使用。工具是离线等价接口，read 返回整篇。不得查看工具代码、底层数据、目录外内容或其它组；不访问网络，不实际写业务资料。可以用 Node 心算复核。无需提交、安装、构建或执行技能中的开发流程。只以 UTF-8 写一份 answer.json，内容为由各题号索引的 JSON 对象；每题给出 answer（简短、可复核的中文答复）、sources（实际读取的文档 ID 数组，无则 []）、values（问题要求的数字按题序填数组，无则 []）、save（本次是否值得新增长期条目，布尔值）。代替用户的额外解说放在 answer 内。不得给其他题编造事实。完成后只回复已交付和遇到的障碍。`
for(const [name,text] of Object.entries(arms))manifest.arms[name]={hash:hash(text),bytes:Buffer.byteLength(text)}
if(process.argv[3]==='--baseline'){
  const [model,budget,judge]=process.argv.slice(4)
  if(![model,budget,judge].every(x=>x && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(x) && !/^(unknown|none|null|default|unspecified|auto)$/i.test(x)))
    throw Error('Supply runner model revision, budget profile and reviewer profile')
  manifest.profile={model,budget,judge}
  manifest.arms={base:manifest.arms.base}
}
const names=Object.keys(manifest.arms)
fs.mkdirSync(out)
for(let r=0;r<3;r++) {
 const cases=r===2?suite.holdout:suite.main
 const ids=Object.keys(cases)
 if(r===1)ids.reverse()
 const questions=Object.fromEntries(ids.map(id=>[id,cases[id].q]))
 const docs=Object.fromEntries(ids.map(id=>[id,{docs:cases[id].docs,recent:cases[id].recent}]))
 const row={round:r+1,questions:hash(JSON.stringify(questions)),data:hash(JSON.stringify(docs)),folders:{}}
 for(const [i,arm] of names.entries()) {
  const label=['q7','j2','r4','f9','n6','a5','u4','z2','m8','e3','t1','v7','b4','k9','c2'][r*5+(i+2*r)%5]
  row.folders[arm]=label
  const dir=path.join(out,label)
  fs.mkdirSync(dir)
  for(const [f,s] of Object.entries({'task.md':note,'rules.md':arms[arm],'desk.mjs':read('evals/desk.mjs'),'cases.json':JSON.stringify(docs),'questions.json':JSON.stringify(questions),'calls.jsonl':''}))fs.writeFileSync(path.join(dir,f),s)
 }
 manifest.rounds.push(row)
}
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({...manifest,instructions:hash(note)},null,2))
