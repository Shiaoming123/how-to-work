// User-level SessionStart. Only the explicit allowlist can select a checkout.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'

const [host, configPath, option] = process.argv.slice(2)
const read = file => fs.readFileSync(file, 'utf8').trim()
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR']) delete env[key]

function select() {
  if (!['codex','claude'].includes(host)) return
  const { light, full } = JSON.parse(read(configPath))
  if (!Array.isArray(light) || !full || typeof full !== 'object' || Array.isArray(full) ||
      ![...light, ...Object.keys(full)].every(p => typeof p === 'string' && path.isAbsolute(p)) ||
      !Object.values(full).every(hosts => Array.isArray(hosts) && hosts.every(h => ['codex','claude'].includes(h)))) {
    throw Error('Expected absolute project roots and native host lists')
  }
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    const match = [...light, ...Object.keys(full)].find(p => !path.relative(p, dir))
    if (match) {
      if (path.relative(match, fs.realpathSync.native(dir))) return
      return { dir, mode: !full[match] ? 'light' : full[match].includes(host) ? 'native' : 'full' }
    }
    if (path.dirname(dir) === dir) return
  }
}

function refresh(root, state) {
  const recent = file => fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 3600000
  if (recent(state)) return 'cached'
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, env, windowsHide: true, timeout: 5000, encoding: 'utf8' })
    if (r.status !== 0) throw Error('git unavailable')
    return r.stdout.trim()
  }
  if (git('branch','--show-current') !== 'master' || git('status','--porcelain')) return 'local changes'
  if (!/^(https:\/\/github\.com\/|git@github\.com:)Shiaoming123\/how-to-work(\.git)?$/i.test(git('remote','get-url','origin'))) return 'unknown remote'
  git('fetch','--quiet','--no-tags','origin','refs/heads/master:refs/remotes/origin/master')
  const target = git('rev-parse','origin/master')
  if (target !== git('rev-parse','HEAD')) {
    const version = ref => {
      const v = git('show', ref + ':VERSION')
      if (!/^\d+\.\d+\.\d+$/.test(v)) throw Error('invalid version')
      return v.split('.').map(Number)
    }
    const [a,b,c] = version('HEAD'), [x,y,z] = version(target)
    if (x !== a || y < b || (y === b && z < c)) return 'version skipped'
    git('merge-base','--is-ancestor','HEAD',target)
    if (git('status','--porcelain') || git('branch','--show-current') !== 'master') return 'local changes'
    git('merge','--ff-only','--quiet',target)
  }
  fs.writeFileSync(state, target)
  return 'checked'
}

function run() {
  if (process.argv.length > 5 || (option && !['--plan','--check'].includes(option))) {
    throw Error('Expected [--plan|--check]')
  }
  const project = select()
  if (option === '--plan') return project?.mode || 'off'
  if (!project || project.mode === 'native') return
  const root = fs.realpathSync(path.join(os.homedir(), '.' + host, 'skills', 'how-to-work'))
  const gitDir = path.join(root,'.git')
  if (!fs.statSync(gitDir).isDirectory()) return
  const lock = path.join(gitDir,'htw-session.lock')
  if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > 120000) fs.unlinkSync(lock)
  fs.writeFileSync(lock, String(process.pid), {flag:'wx'})
  try {
    if (project.mode === 'light') return refresh(root, path.join(gitDir,'htw-last-check'))
    // Only use the installed synchronizer. Its --auto checks the project's opt-in and patch baselines.
    const config = JSON.parse(read(path.join(project.dir,'.workrules','harness.json')))
    if (config.skill?.autoUpdate !== true) return 'disabled'
    const r = spawnSync(process.execPath, [path.join(root,'scripts/skill-sync.mjs'),'--auto','--project',project.dir],
      {cwd:root, env:{...env, HOW_TO_WORK_SKILL:root}, timeout:18000, windowsHide:true, encoding:'utf8'})
    if (!option && r.stdout?.includes('conflict')) console.log(JSON.stringify({systemMessage:r.stdout.trim()}))
    return r.status === 0 ? 'full' : 'sync skipped'
  } finally { fs.unlinkSync(lock) }
}
try {
  const result = run()
  if (option === '--plan' || option === '--check') console.log(result || 'skip')
} catch (e) {
  if (option === '--check' || option === '--plan') { console.error(e.message); process.exitCode = 1 }
}
