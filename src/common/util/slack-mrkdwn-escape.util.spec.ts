import { escapeSlackMrkdwn } from './slack-mrkdwn-escape.util';

describe('escapeSlackMrkdwn', () => {
  it('&·<·> 를 엔티티로 바꾸고 나머지 문자는 그대로 둔다', () => {
    expect(escapeSlackMrkdwn('a < b && c > d *굵게* `코드`')).toBe(
      'a &lt; b &amp;&amp; c &gt; d *굵게* `코드`',
    );
  });

  it('이미 엔티티인 문자열의 & 도 한 번만 escape 한다', () => {
    expect(escapeSlackMrkdwn('&lt;tag&gt;')).toBe('&amp;lt;tag&amp;gt;');
  });

  it('빈 문자열은 빈 문자열이다', () => {
    expect(escapeSlackMrkdwn('')).toBe('');
  });
});
