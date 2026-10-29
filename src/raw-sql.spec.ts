// Static check (architecture §10): every raw query in a tenant repository filters on tenant_id, and no source
// file uses the unsafe raw APIs.
import fs from 'node:fs';
import path from 'node:path';

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'generated' ? [] : files(p);
    return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}

describe('raw SQL rules', () => {
  const src = files(path.join(__dirname));

  it('tenant repositories include tenant_id in every $queryRaw / $executeRaw', () => {
    const offenders: string[] = [];
    for (const f of src.filter((p) => p.endsWith('.repository.ts'))) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\$(?:queryRaw|executeRaw)\s*(?:<[^>]*>)?\s*`([^`]*)`/g)) {
        if (!/tenant_id/.test(m[1] ?? '')) offenders.push(path.relative(__dirname, f));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('nothing uses $queryRawUnsafe or $executeRawUnsafe', () => {
    expect(src.filter((f) => /\$(queryRaw|executeRaw)Unsafe/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
  });
});
