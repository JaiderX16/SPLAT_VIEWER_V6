/**
 * Autoverificación: la CSP de vercel.json permite el script en línea de index.html (tema sin parpadeo).
 * Si cambias ese script, actualiza su hash en vercel.json o el navegador lo bloqueará en producción.
 * Ejecutar: node src/lib/cspHash.check.ts
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FALLA: ${what}`);
  console.log(`ok  ${what}`);
};

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const csp: string = config.headers
  .flatMap((rule: { headers: { key: string; value: string }[] }) => rule.headers)
  .find((header: { key: string }) => header.key === 'Content-Security-Policy').value;

const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
check(inline.length > 0, 'index.html tiene su script de tema en línea');
for (const script of inline) {
  const hash = `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
  check(csp.includes(hash), `la CSP permite el script en línea ${hash}`);
}
