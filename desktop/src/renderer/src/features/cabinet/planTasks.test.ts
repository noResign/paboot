import { describe, expect, it } from 'vitest';
import { parsePlanTasks } from './planTasks';

describe('parsePlanTasks', () => {
  it('finds checkbox stages at any indent and bullet style', () => {
    const stages = parsePlanTasks('- [ ] 第一步\n  - [x] 第二步\n* [X] 第三步\n- 普通条目');
    expect(stages).toEqual([
      { index: 0, done: false, text: '第一步' },
      { index: 1, done: true, text: '第二步' },
      { index: 2, done: true, text: '第三步' },
    ]);
  });

  it('returns an empty list for plans without stages', () => {
    expect(parsePlanTasks('# 方案\n\n没有阶段')).toEqual([]);
  });

  it('ignores task syntax inside fenced code blocks', () => {
    const stages = parsePlanTasks(
      ['- [ ] real', '```md', '- [ ] example', '```', '~~~', '- [x] sample', '~~~', '- [ ] last'].join(
        '\n',
      ),
    );
    expect(stages).toEqual([
      { index: 0, done: false, text: 'real' },
      { index: 1, done: false, text: 'last' },
    ]);
  });
});
