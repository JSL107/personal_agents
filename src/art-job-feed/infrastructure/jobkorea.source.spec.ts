import { JobkoreaSource } from './jobkorea.source';

const respond = (html: string) => {
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => html,
  })) as never;
};

describe('JobkoreaSource', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('1쪽 총건수가 있는데 행을 하나도 못 읽으면 구조 변경으로 던진다', async () => {
    respond(
      '<input type="hidden" id="hdnGICnt" value="507" /><div>바뀐 마크업</div>',
    );
    await expect(new JobkoreaSource().fetchLatest(1)).rejects.toThrow(
      '마크업 변경 의심',
    );
  });

  it('뒤쪽 빈 페이지는 목록 끝이라 정상이다', async () => {
    respond('<input type="hidden" id="hdnGICnt" value="507" /><table></table>');
    await expect(new JobkoreaSource().fetchLatest(14)).resolves.toEqual({
      received: 0,
      listings: [],
    });
  });

  it('검색 결과가 정말 0건이면 정상이다', async () => {
    respond('<input type="hidden" id="hdnGICnt" value="0" /><table></table>');
    await expect(new JobkoreaSource().fetchLatest(1)).resolves.toEqual({
      received: 0,
      listings: [],
    });
  });
});
