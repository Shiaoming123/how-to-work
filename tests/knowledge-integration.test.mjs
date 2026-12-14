import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { CORE_ASSETS, assetDest, computeTreeHash } from '../scripts/lib/skill-lock.mjs'

const source = path.resolve(import.meta.dirname, '..')
const knowledge = 'skills/knowledge-use/SKILL.md'

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'htw-knowledge-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const installed = path.join(dir, 'skill')
  const project = path.join(dir, 'project with spaces')
  const write = (root, rel, value) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    fs.writeFileSync(path.join(root, rel), value)
  }
  for (const rel of ['SKILL.md', 'VERSION', ...CORE_ASSETS]) {
    assert.ok(fs.existsSync(path.join(source, rel)), `release asset missing: ${rel}`)
    write(installed, rel, fs.readFileSync(path.join(source, rel)))
  }
  write(project, '.workrules/harness.json', JSON.stringify({ project: { name: 'test' }, todo: [] }))
  const run = (script, args = []) => spawnSync(process.execPath, [path.join(project, script), ...args], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, HOW_TO_WORK_SKILL: installed, CLAUDE_PROJECT_DIR: project },
  })
  const sync = () => spawnSync(process.execPath, [path.join(installed, 'scripts/skill-sync.mjs'), '--update', '--project', project], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, HOW_TO_WORK_SKILL: installed },
  })
  return { installed, project, write, sync, run }
}

test('one update supplies the knowledge skill, tool and session entry without separate installation', (t) => {
  const f = fixture(t)
  const result = f.sync()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(path.join(f.project, '.workrules/knowledge-use.md'), 'utf8'), fs.readFileSync(path.join(f.installed, knowledge), 'utf8'))
  assert.equal(fs.readFileSync(path.join(f.project, 'scripts/knowledge.mjs'), 'utf8'), fs.readFileSync(path.join(f.installed, 'scripts/knowledge.mjs'), 'utf8'))
  const config = JSON.parse(fs.readFileSync(path.join(f.project, '.workrules/harness.json'), 'utf8'))
  // 锁必须等于本次安装的版本；读源 VERSION，避免每次发版都来改断言
  assert.equal(config.skill.version, fs.readFileSync(path.join(source, 'VERSION'), 'utf8').trim())
  assert.ok(config.skill.assets[knowledge])
  assert.ok(config.skill.assets['scripts/knowledge.mjs'])
  assert.ok(config.skill.assets['scripts/handoff.mjs'])
  const before = computeTreeHash(f.installed)
  f.write(f.installed, knowledge, '# Changed knowledge behavior\n')
  assert.notEqual(computeTreeHash(f.installed), before)
  assert.equal(assetDest(knowledge), path.join('.workrules', 'knowledge-use.md'))
})

test('minor upgrade adds missing knowledge assets while preserving an existing project patch', (t) => {
  const f = fixture(t)
  const skillText = fs.readFileSync(path.join(f.installed, knowledge))
  const tool = fs.readFileSync(path.join(f.installed, 'scripts/knowledge.mjs'))
  fs.unlinkSync(path.join(f.installed, knowledge))
  fs.unlinkSync(path.join(f.installed, 'scripts/knowledge.mjs'))
  f.write(f.installed, 'VERSION', '3.1.0\n')
  assert.equal(f.sync().status, 0)
  const local = '// existing project patch\n'
  f.write(f.project, 'scripts/retro.mjs', local)
  f.write(f.installed, 'VERSION', '3.8.0\n')
  f.write(f.installed, knowledge, skillText)
  f.write(f.installed, 'scripts/knowledge.mjs', tool)
  const result = f.sync()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(path.join(f.project, 'scripts/retro.mjs'), 'utf8'), local)
  assert.ok(fs.existsSync(path.join(f.project, '.workrules/knowledge-use.md')))
  assert.ok(fs.existsSync(path.join(f.project, 'scripts/knowledge.mjs')))
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.project, '.workrules/harness.json'))).skill.version, '3.8.0')
})

test('session entry remains advisory without knowledge configuration and does not run the knowledge tool', (t) => {
  const f = fixture(t)
  assert.equal(f.sync().status, 0)
  f.write(f.project, 'scripts/knowledge.mjs', "throw new Error('must not run during SessionStart')\n")
  const result = f.run('.claude/hooks/session-check.mjs')
  assert.equal(result.status, 0, result.stderr)
  const data = JSON.parse(result.stdout)
  const context = data.hookSpecificOutput.additionalContext
  assert.match(context, /\.workrules\/knowledge-use\.md/)
  assert.match(context, /未配置或未认证时继续开发/)
  assert.match(context, /默认只形成保存候选/)
  assert.doesNotMatch(data.systemMessage || '', /收尾判断/)
  fs.unlinkSync(path.join(f.project, '.workrules/knowledge-use.md'))
  const missing = f.run('.claude/hooks/session-check.mjs')
  assert.equal(missing.status, 0, missing.stderr)
  assert.doesNotMatch(missing.stdout, /收尾判断/)
})

test('pending questions are counted without injecting content, resolved items disappear',async t=>{
 const f=fixture(t)
 assert.equal(f.sync().status,0)
 const {review}=await import('../scripts/recheck.mjs')
 const home=path.dirname(f.project)
 const start=()=>spawnSync(process.execPath,['.claude/hooks/session-check.mjs'],{cwd:f.project,encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home,HOW_TO_WORK_SKILL:f.installed,CLAUDE_PROJECT_DIR:f.project}}).stdout
 const {id,rev}=review(f.project,'open',{topic:'sample',scope:'device',question:'private issue',basis:'two notes',next:'check file'},home)
 const active=start()
 assert.match(active,/1 个待核问题/)
 assert.match(active,/recheck[.]mjs index/)
 assert.doesNotMatch(active,/private issue|sample|two notes/)
 review(f.project,'resolve',{id,rev,result:'present',check:'read config',proof:[{file:'.workrules/harness.json',contains:'project'}]},home)
 assert.doesNotMatch(start(),/个待核问题/)
})
