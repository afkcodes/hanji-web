/**
 * Plain CSS scales only with rules. This enforces them, and fails the build on any breach:
 *  1. every component stylesheet is wrapped in `@layer hj.components`;
 *  2. every class it defines is prefixed `hj-<slug>` (its own namespace);
 *  3. no class is defined by two components;
 *  4. no raw hex colours outside the tokens package (use --hj-* tokens);
 *  5. spacing (padding, gap, margin) in px scales with density: calc(Npx * var(--hj-density)) or --hj-space-*;
 *  6. every non-pill token radius also sets corner-shape, so hanji's continuous corner shows;
 *  7. a pill or circle radius never keeps that squircle: a superellipse squares its round ends.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const comps = join(root, 'packages', 'react', 'src', 'components');
const errors: string[] = [];
const owner = new Map<string, string>();

/** Classes shared on purpose: hanji's system classes, usable inside any component's CSS. */
const SHARED = new Set(['hj-icon', 'hj-theme', 'hj-sr-only']);

for (const d of readdirSync(comps, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const slug = d.name;
  const file = join(comps, slug, `${slug}.css`);
  if (!existsSync(file)) continue;
  const raw = readFileSync(file, 'utf8');
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const rel = file.replace(`${root}/`, '');
  if (!/^\s*@layer\s+hj\.components\s*\{/.test(css))
    errors.push(`${rel}: must start with @layer hj.components { … }`);
  // class selectors (skip things inside url(), and numbers like .5)
  const selectors = (css.replace(/\{[^{}]*\}/g, '{}').match(/[^{}]+(?=\{)/g) ?? []).filter(
    (s) => !s.trim().startsWith('@'),
  );
  for (const sel of selectors) {
    for (const m of sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
      const cls = m[1] ?? '';
      if (SHARED.has(cls)) continue;
      if (!cls.startsWith(`hj-${slug}`)) {
        errors.push(`${rel}: .${cls} is outside this component's namespace (hj-${slug}…)`);
        continue;
      }
      const prev = owner.get(cls);
      if (prev && prev !== slug) errors.push(`${rel}: .${cls} is also defined by ${prev}`);
      owner.set(cls, slug);
    }
  }
  for (const [, body] of css.matchAll(/\{([^{}]*)\}/g)) {
    const decls = (body ?? '').split(';').map((x) => x.trim());
    for (const decl of decls) {
      const m =
        /^(padding(?:-[a-z-]+)?|gap|row-gap|column-gap|margin(?:-[a-z-]+)?)\s*:\s*(.+)$/.exec(decl);
      if (!m) continue;
      const value = m[2] ?? '';
      const big = [...value.matchAll(/(?<![\w.-])(-?\d+(?:\.\d+)?)px/g)].some(
        (n) => Math.abs(Number(n[1])) >= 3,
      );
      if (big && !/--hj-density|--hj-space-/.test(value))
        errors.push(
          `${rel}: "${d}" ignores density — use calc(Npx * var(--hj-density)) or --hj-space-*`,
        );
    }
    if (
      /border-radius\s*:[^;]*--hj-radius-(xs|sm|md|lg|xl)\b/.test(body ?? '') &&
      !/corner-shape\s*:/.test(body ?? '')
    ) {
      errors.push(
        `${rel}: a token radius without corner-shape — add corner-shape: var(--hj-corner-shape, round)`,
      );
    }
  }
  for (const e of roundPills(css)) errors.push(`${rel}: ${e}`);
  const hex = css.match(/#[0-9a-fA-F]{3,8}\b/g);
  if (hex) errors.push(`${rel}: raw colour ${[...new Set(hex)].join(', ')} — use --hj-* tokens`);
}

/** The value a rule body gives `prop`: the last declaration wins. */
function lastValue(body: string, prop: string): string | undefined {
  return [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))]
    .at(-1)?.[1]
    ?.trim();
}

/**
 * Rule 7. A rule that draws a pill or a circle must not leave the element with a squircle
 * corner-shape — set in the same rule, or in another rule of the file that can match the same
 * element (same subject, no clashing attribute value) and that the pill's radius outranks.
 */
function roundPills(css: string): string[] {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m, order) => {
    const body = m[2] ?? '';
    const radius = lastValue(body, 'border-radius');
    const shape = lastValue(body, 'corner-shape');
    return (m[1] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('@'))
      .map((sel) => {
        const last = sel.split(/\s*[\s>+~]\s*/).at(-1) ?? '';
        const attrs = new Map(
          [...last.matchAll(/\[([\w-]+)=['"]?([^'"\]]*)['"]?\]/g)].map((a) => [a[1], a[2]]),
        );
        const s = sel.replace(/::[\w-]+/g, ' x');
        const weight =
          (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g)?.length ?? 0) * 100 +
          (s.match(/(?:^|[\s>+~(])[a-z][\w-]*/gi)?.length ?? 0);
        return {
          sel,
          subject:
            (/^[\w.-]*?(?=[[:]|$)/.exec(last)?.[0] ?? last) + (/::[\w-]+/.exec(last)?.[0] ?? ''),
          attrs,
          weight,
          order,
          pill: radius !== undefined && /--hj-radius-pill|(?<![\d.])(50%|999px)/.test(radius),
          radius: radius !== undefined,
          squircle: shape !== undefined && !/^(round|inherit)$/.test(shape),
          round: shape === 'round',
        };
      });
  });
  const out: string[] = [];
  for (const p of rules) {
    if (!p.pill || p.round) continue;
    if (p.squircle) {
      out.push(`"${p.sel}" draws a pill with a squircle corner-shape — use corner-shape: round`);
      continue;
    }
    const by = rules.find(
      (q) =>
        q.squircle &&
        q.subject === p.subject &&
        ![...q.attrs].some(([k, v]) => p.attrs.has(k) && p.attrs.get(k) !== v) &&
        (!q.radius || p.weight > q.weight || (p.weight === q.weight && p.order > q.order)),
    );
    if (by)
      out.push(
        `"${p.sel}" draws a pill, but "${by.sel}" gives it a squircle — add corner-shape: round`,
      );
  }
  return out;
}

if (errors.length) {
  console.error(
    `lint:css — ${errors.length} problem(s)\n${errors.map((e) => `  ✗ ${e}`).join('\n')}`,
  );
  process.exit(1);
}
console.log(`lint:css — ${owner.size} classes, all namespaced, no collisions`);
