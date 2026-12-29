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

function clausesOf(text) {
  return String(text || '').split(/[\r\n.;,!?|]+/).map((c) => c.trim()).filter(Boolean);
}

function isNegated(text, phrase) {
  const target = words(phrase);
  if (!target.length) return false;
  for (const clause of clausesOf(text)) {
    const source = words(clause);
    for (let i = 0; i <= source.length - target.length; i++) {
      if (!target.every((word, offset) => source[i + offset] === word)) continue;
      const prior = source.slice(Math.max(0, i - 4), i);
      const boundary = new Set(['untuk', 'for', 'with', 'dengan', 'dan', 'and', 'but', 'tapi', 'namun']);
      for (let index = 0; index < prior.length; index += 1) {
        const word = prior[index];
        const negator = ['bukan', 'tanpa', 'jangan', 'exclude', 'no', 'without', 'not', 'ga', 'gak', 'nggak'].includes(word)
          || (word === 'do' && prior[index + 1] === 'not')
          || (word === 'tidak' && ['perlu', 'pakai', 'gunakan', 'ada'].includes(prior[index + 1]));
        if (negator && !prior.slice(index + 1).some((item) => boundary.has(item))) return true;
      }
    }
  }
  return false;
}

function positive(text, cues) {
  const clauses = clausesOf(text);
  return cues.some((cue) => clauses.some((clause) => hasPhrase(clause, cue) && !isNegated(clause, cue)));
}

function classifyPlatform(requirements = []) {
  const text = requirements.map((item) => String(item.description || '')).join('\n');
  const web = positive(text, ['website', 'web app', 'web', 'situs', 'portal', 'browser', 'landing page']);
  const game = positive(text, ['game', 'permainan', 'platformer', 'rpg']);
  const mobile = positive(text, ['android', 'ios', 'mobile', 'ponsel']);
  const desktop = positive(text, ['desktop', 'windows', 'linux', 'macos']);
  const targets = [web && 'web', game && 'game', mobile && 'mobile', desktop && 'desktop'].filter(Boolean);
  if (!targets.length) return { status: 'undecided', value: null, targets: [], sourceIds: [] };
  const cuesByTarget = {
    web: ['website', 'web app', 'web', 'situs', 'portal', 'browser', 'landing page'],
    game: ['game', 'permainan', 'platformer', 'rpg'],
    mobile: ['android', 'ios', 'mobile', 'ponsel'],
    desktop: ['desktop', 'windows', 'linux', 'macos'],
  };
  return {
    status: 'defined',
    value: targets.join(' + '),
    targets,
    sourceIds: requirements.filter((item) => targets.some((target) => positive(item.description, cuesByTarget[target]))).flatMap((item) => item.sourceIds || []),
  };
}

function deriveArchitecture(requirements = [], ledger = []) {
  const active = requirements.filter((item) => item.status === 'active');
  const text = active.map((item) => String(item.description || '')).join('\n');
  const platform = classifyPlatform(active);
  const explicitBackend = positive(text, ['backend', 'api', 'server', 'endpoint']);
  const explicitStorage = positive(text, ['database', 'basis data', 'persist', 'penyimpan', 'penyimpanan data', 'simpan data', 'records', 'store data', 'save data', 'cloud storage', 'save progress', 'progres']);
  const explicitlyNoBackend = !explicitBackend
    && ['backend', 'api', 'server'].some((cue) => hasPhrase(text, cue) && isNegated(text, cue));
  const backend = explicitBackend || (explicitStorage && positive(text, ['cloud', 'hosted', 'remote']));
  const storageValue = active.map((item) => item.description).find((description) =>
    positive(description, ['database', 'basis data', 'penyimpan', 'penyimpanan data', 'cloud storage', 'records', 'store data', 'save progress', 'save data', 'progres']));
  const activeSourceIds = new Set(active.flatMap((item) => item.sourceIds || []));
  const technologyDecisions = [];
  const nonTechnology = new Set(['with', 'yang', 'untuk', 'dengan', 'atau', 'menjadi', 'lebih', 'cepat', 'hijau', 'diterima', 'baik', 'buruk', 'bahasa', 'language', 'indonesia', 'english', 'user', 'pengguna', 'hasil', 'fitur', 'produk']);
  const recordTechnology = (value, role, sourceId, decisionBy) => {
    const candidate = String(value || '').trim().replace(/[.!?]+$/, '').trim();
    const first = candidate.split(/\s+/)[0]?.toLocaleLowerCase('id-ID');
    if (!candidate || candidate.length > 100 || !first || nonTechnology.has(first)) return;
    if (/^(?:menjadi|diterima|lebih cepat|lebih baik|bahasa indonesia)$/i.test(candidate)) return;
    technologyDecisions.push({ value: candidate, role: role || 'unspecified', status: 'decided', sourceId: sourceId || null, decisionBy });
  };
  for (const requirement of active) {
    const text = String(requirement.description || '');
    const role = ['database', 'backend', 'frontend', 'technical'].includes(requirement.category) ? requirement.category : 'unspecified';
    const explicit = text.match(/\b(?:pakai|gunakan|memakai|menggunakan|use|using)\s+([^,.;\n]+)/i)
      || text.match(/\b(?:database|basis data|storage|backend|frontend|framework|runtime|engine)\s*[:=]\s*([^,.;\n]+)/i);
    if (explicit) {
      const value = explicit[1].trim().replace(/\s+(?:as|for|untuk|sebagai|with|dengan|yang)\s+.*$/i, '').trim();
      const inferredRole = /database|basis data|storage/i.test(explicit[0]) ? 'database' : role;
      recordTechnology(value, inferredRole, requirement.sourceIds?.[0], 'user_requirement');
    }
    // Explicitly categorized replacement values (for example database -> X)
    // inherit the role from the matched active user requirement.
    if (role !== 'unspecified' && !explicit && /^[\p{L}\p{N}][\p{L}\p{N}._+\-]*$/u.test(text.trim())) {
      recordTechnology(text.trim(), role, requirement.sourceIds?.[0], 'user_requirement');
    }
  }
  for (const revision of ledger) {
    for (const operation of revision.operations || []) {
      if (!operation.technologyDecision || operation.status !== 'active' || !activeSourceIds.has(revision.id)) continue;
      recordTechnology(operation.value, operation.role || 'unspecified', revision.id, 'user_revision');
    }
  }
  const technologies = [...new Map(technologyDecisions.filter((item) => item.value).map((item) => [`${item.role}:${item.value.toLocaleLowerCase('id-ID')}`, item])).values()];
  // Keputusan database hanya berasal dari teknologi ber-role database yang
  // dinyatakan sumber aktif; teknologi role lain tidak boleh dianggap database.
  const database = technologies.filter((item) => item.role === 'database').map((item) => item.value).join(', ') || null;
  return {
    platform,
    backend: { status: explicitlyNoBackend ? 'not_applicable' : backend ? 'applicable' : 'undecided', value: explicitlyNoBackend ? false : backend ? true : null, sourceIds: active.filter((item) => positive(item.description, ['backend', 'api', 'server', 'endpoint', 'cloud'])).flatMap((item) => item.sourceIds || []) },
    storage: { status: explicitStorage ? 'applicable' : 'undecided', value: explicitStorage ? String(storageValue || '') : null, sourceIds: active.filter((item) => positive(item.description, ['database', 'basis data', 'penyimpan', 'penyimpanan data', 'cloud storage', 'records', 'store data', 'save progress', 'save data', 'progres'])).flatMap((item) => item.sourceIds || []) },
    database,
    technologies: { status: technologies.length ? 'decided' : 'undecided', decisions: technologies },
  };
}

module.exports = { words, hasPhrase, isNegated, positive, classifyPlatform, deriveArchitecture };
