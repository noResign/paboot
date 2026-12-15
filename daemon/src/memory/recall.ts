/**
 * Per-turn recall triggers & full-prompt query tokenizer (Memory v2).
 *
 * Most Chinese domain nouns (柯基, 疫苗, 上海, 香菜, 迁移, 架构) are 2 characters,
 * while FTS5 trigram accelerates >=3-char substrings. We extract Latin tokens,
 * short intact clauses, 2-grams and 3-grams evenly across every segment (with
 * tail-preserving stride when a single unpunctuated clause is very long) so
 * keywords at the end of a long sentence are never starved.
 */
const RECALL_CUES = [
  /上次/,
  /之前/,
  /以前/,
  /记得/,
  /我说过/,
  /还记得/,
  /前面说/,
  /继续/,
  /接着/,
  /接下来/,
  /last time/i,
  /remember/i,
  /previously/i,
  /continue/i,
];

const CUE_WORDS =
  /(上次|之前|以前|记得|我说过|还记得|前面说|说过的|继续|接着|接下来|是什么|怎么样|怎么弄|哪一个?|哪些|哪里|适合|帮我|请问|一下|现在|可以|能不能|今天|我们|打算|顺便|看看|吗|呢|吧|啊|的|了|在|和|与|或|last time|remember|previously|continue)/gi;

export function shouldRecall(prompt: string): boolean {
  return RECALL_CUES.some((pattern) => pattern.test(prompt));
}

export function recallQuery(prompt: string, maxTerms = 48): string {
  const stripped = prompt.replace(CUE_WORDS, ' ').trim();
  const segments = stripped
    .split(/[\s，。！？、,.!?;:：；（）()【】\[\]「」“”"'`]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const latin: string[] = [];
  const cjkSegments: string[] = [];
  for (const segment of segments) {
    if (/^[A-Za-z0-9_./:-]+$/.test(segment)) {
      if (segment.length >= 2) latin.push(segment);
    } else {
      for (const token of segment.match(/[A-Za-z0-9_./:-]{2,}|[\u3400-\u9fff]+/g) ?? []) {
        if (/^[A-Za-z0-9_./:-]+$/.test(token)) latin.push(token);
        else cjkSegments.push(token);
      }
    }
  }

  const terms = new Set<string>();
  for (const word of latin) {
    terms.add(word);
    if (terms.size >= maxTerms) return [...terms].join(' ');
  }

  // Pass 1: short intact CJK words (2–4 chars) across all segments.
  for (const seg of cjkSegments) {
    const chars = Array.from(seg);
    if (chars.length >= 2 && chars.length <= 4) {
      terms.add(seg);
      if (terms.size >= maxTerms) return [...terms].join(' ');
    }
  }

  // Pass 2: 2-grams across every segment (interleaved head & tail so long
  // unpunctuated sentences always keep both leading and trailing nouns).
  for (const seg of cjkSegments) {
    for (const gram of sampleNgrams(Array.from(seg), 2, 24)) {
      terms.add(gram);
      if (terms.size >= maxTerms) return [...terms].join(' ');
    }
  }

  // Pass 3: 3-grams for FTS5 trigram acceleration when budget remains.
  for (const seg of cjkSegments) {
    for (const gram of sampleNgrams(Array.from(seg), 3, 16)) {
      terms.add(gram);
      if (terms.size >= maxTerms) return [...terms].join(' ');
    }
  }

  return [...terms].join(' ');
}

function sampleNgrams(chars: readonly string[], size: number, cap: number): string[] {
  if (chars.length < size) return [];
  const all: string[] = [];
  for (let index = 0; index + size <= chars.length; index += 1) {
    all.push(chars.slice(index, index + size).join(''));
  }
  if (all.length <= cap) return all;
  // Evenly sample from start to end, always including the very last n-gram.
  const out: string[] = [];
  const step = (all.length - 1) / (cap - 1);
  for (let i = 0; i < cap; i += 1) {
    out.push(all[Math.round(i * step)]!);
  }
  return out;
}
