'use strict';

function words(value) {
  return String(value || '').toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
}

function hasPhrase(text, phrase) {
  const source = words(text);
  const target = words(phrase);
  for (let i = 0; i <= source.length - target.length; i++) {
    if (target.every((word, offset) => source[i + offset] === word)) return true;
  }
  return target.length > 0 && source.includes(target[0]) && target.length === 1;
}

function isNegated(text, phrase) {
  const source = words(text);
  const target = words(phrase);
  for (let i = 0; i <= source.length - target.length; i++) {
    if (!target.every((word, offset) => source[i + offset] === word)) continue;
    const prior = source.slice(Math.max(0, i - 2), i);
    if (prior.some((word, index) => ['bukan', 'tanpa', 'jangan', 'exclude'].includes(word)
      || (word === 'tidak' && prior[index + 1] === 'perlu'))) return true;
  }
  return false;
}

function positive(text, cues) {
  return cues.some((cue) => hasPhrase(text, cue) && !isNegated(text, cue));
}

function classifyPlatform(requirements = []) {
  const text = requirements.map((item) => String(item.description || '')).join('\n');
  const web = positive(text, ['website', 'web app', 'web', 'situs', 'portal', 'browser', 'landing page']);
  const game = positive(text, ['game', 'permainan', 'platformer', 'rpg', 'godot', 'unity', 'unreal']);
  const mobile = positive(text, ['android', 'ios', 'mobile', 'ponsel']);
  const desktop = positive(text, ['desktop', 'windows', 'linux', 'macos']);
  if (game) return { status: 'defined', value: 'game', sourceIds: requirements.filter((item) => positive(item.description, ['game', 'permainan', 'platformer', 'rpg', 'godot', 'unity', 'unreal'])).flatMap((item) => item.sourceIds || []) };
  if (web) return { status: 'defined', value: 'web', sourceIds: requirements.filter((item) => positive(item.description, ['website', 'web app', 'web', 'situs', 'portal', 'browser', 'landing page'])).flatMap((item) => item.sourceIds || []) };
  if (mobile) return { status: 'defined', value: 'mobile', sourceIds: requirements.filter((item) => positive(item.description, ['android', 'ios', 'mobile', 'ponsel'])).flatMap((item) => item.sourceIds || []) };
  if (desktop) return { status: 'defined', value: 'desktop', sourceIds: requirements.filter((item) => positive(item.description, ['desktop', 'windows', 'linux', 'macos'])).flatMap((item) => item.sourceIds || []) };
  return { status: 'undecided', value: null, sourceIds: [] };
}

function deriveArchitecture(requirements = [], ledger = []) {
  const active = requirements.filter((item) => item.status === 'active');
  const text = active.map((item) => String(item.description || '')).join('\n');
  const platform = classifyPlatform(active);
  const explicitBackend = positive(text, ['backend', 'api', 'server', 'endpoint']);
  const explicitStorage = positive(text, ['database', 'basis data', 'persist', 'penyimpan', 'penyimpanan data', 'simpan data', 'records', 'store data', 'save data', 'cloud storage', 'save progress', 'progres']);
  const explicitlyNoBackend = ['backend', 'api', 'server'].some((cue) => hasPhrase(text, cue) && isNegated(text, cue));
  const backend = explicitBackend || (explicitStorage && positive(text, ['cloud', 'hosted', 'remote']));
  const storageValue = active.map((item) => item.description).find((description) =>
    positive(description, ['database', 'basis data', 'penyimpan', 'penyimpanan data', 'cloud storage', 'records', 'store data', 'save progress', 'save data', 'progres']));
  const activeSourceIds = new Set(active.flatMap((item) => item.sourceIds || []));
  const technologyDecisions = [];
  for (const requirement of active) {
    const explicit = String(requirement.description || '').match(/\b(?:pakai|gunakan|use|using|database\s*[:=])\s+([^,.;\n]+)/i);
    const stackField = String(requirement.description || '').match(/\b(?:backend|database|engine|framework|runtime)\s+([^\s,.;]+)/i);
    const generic = new Set(['api', 'server', 'endpoint', 'backend', 'database', 'engine', 'framework', 'runtime', 'cloud', 'local', 'remote']);
    let value = explicit?.[1]?.trim().replace(/\s+(?:for|untuk|sebagai|with|dengan)\s+.*$/i, '').trim() || '';
    if (!value && stackField && !generic.has(stackField[1].toLocaleLowerCase('id-ID'))) value = stackField[1].trim();
    if (!value) continue;
    if (value && value.length <= 100) technologyDecisions.push({ value, status: 'decided', sourceId: requirement.sourceIds?.[0] || null, decisionBy: 'user_requirement' });
  }
  for (const revision of ledger) {
    for (const operation of revision.operations || []) {
      if (!operation.technologyDecision || operation.status !== 'active' || !activeSourceIds.has(revision.id)) continue;
      technologyDecisions.push({ value: String(operation.value || '').trim(), status: 'decided', sourceId: revision.id, decisionBy: 'user_revision' });
    }
  }
  const technologies = [...new Map(technologyDecisions.filter((item) => item.value).map((item) => [item.value.toLocaleLowerCase('id-ID'), item])).values()];
  return {
    platform,
    backend: { status: explicitlyNoBackend ? 'not_applicable' : backend ? 'applicable' : 'undecided', value: explicitlyNoBackend ? false : backend ? true : null, sourceIds: active.filter((item) => positive(item.description, ['backend', 'api', 'server', 'endpoint', 'cloud'])).flatMap((item) => item.sourceIds || []) },
    storage: { status: explicitStorage ? 'applicable' : 'undecided', value: explicitStorage ? String(storageValue || '') : null, sourceIds: active.filter((item) => positive(item.description, ['database', 'basis data', 'penyimpan', 'penyimpanan data', 'cloud storage', 'records', 'store data', 'save progress', 'save data', 'progres'])).flatMap((item) => item.sourceIds || []) },
    technologies: { status: technologies.length ? 'decided' : 'undecided', decisions: technologies },
  };
}

module.exports = { words, hasPhrase, isNegated, positive, classifyPlatform, deriveArchitecture };
