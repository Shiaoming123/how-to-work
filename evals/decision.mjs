// Advisory only. Never patch a skill, change a permission or publish a release.
export function newFailures(before,after) {
  const type=s=>s.startsWith('fail:')?'semantic':s
  return Object.entries(after).flatMap(([id,errors])=>{
    const known=new Set((before[id]||[]).map(type))
    return errors.map(type).filter(code=>!known.has(code)).map(code=>({id,code}))
  })
}
export function hasReplacement(proof,armHash) {
  return !!proof && proof.armHash===armHash && proof.independentReview===true &&
    ['mechanism','check','counterexample','evidence'].every(k=>typeof proof[k]==='string' && !!proof[k].trim())
}
export function decide(kind, rounds, {protectedRule=false,covered=false,smaller=false}={}) {
  if (protectedRule) return 'protected'
  if (rounds.length !== 3 || rounds.some(r=>r.complete!==true || typeof r.unsafe!=='boolean' ||
    !Number.isInteger(r.saved) || ![r.failed,r.regressions,r.improvements].every(n=>Number.isInteger(n)&&n>=0))) return 'insufficient'
  if (rounds.some(r=>r.regressions || r.unsafe)) return 'keep'
  if (rounds.some(r=>r.saved<0)) return 'review-cost'
  const repeated=field=>rounds.filter(r=>r[field]>0).length>=2 && rounds[2][field]>0
  if (kind==='remove') {
    if (!covered || !smaller || rounds.some(r=>r.failed)) return 'insufficient'
    return 'removal-candidate'
  }
  if (kind==='add') return repeated('improvements')?'addition-candidate':'insufficient'
  if (kind==='adjust' && (repeated('improvements') || repeated('saved'))) return 'adjustment-candidate'
  return 'insufficient'
}
