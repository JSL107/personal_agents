import { GreetingSource } from './greeting.source';

const page = (title: string): string => {
  const data = {
    props: {
      pageProps: {
        dehydratedState: {
          queries: [
            {
              queryKey: ['openings'],
              state: {
                data: [{ openingId: 7, title, group: { name: '회사' } }],
              },
            },
          ],
        },
      },
    },
  };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
};

describe('GreetingSource', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const sourceWith = (urls: string[]): GreetingSource => {
    const source = new GreetingSource();
    Object.assign(source, {
      companies: urls.map((url, index) => ({ key: `c${index}`, url })),
    });
    return source;
  };

  it('한 회사가 실패해도 나머지 회사 공고를 돌려준다', async () => {
    global.fetch = jest.fn(async (url: string) => {
      return url.includes('broken')
        ? { ok: false, status: 404, text: async () => '' }
        : { ok: true, status: 200, text: async () => page('원화가') };
    }) as never;
    const result = await sourceWith([
      'https://broken.career.greetinghr.com/',
      'https://ok.career.greetinghr.com/',
    ]).fetchLatest(1);
    expect(result.received).toBe(1);
    expect(result.listings.map((listing) => listing.sourceId)).toEqual([
      'gr-c1-7',
    ]);
    expect(result.parts).toEqual([
      { name: 'c0', error: expect.stringContaining('404') },
      { name: 'c1', error: null },
    ]);
  });

  it('회사가 전부 실패하면 던진다', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '<html></html>',
    })) as never;
    await expect(
      sourceWith(['https://a.career.greetinghr.com/']).fetchLatest(1),
    ).rejects.toThrow('전부 실패');
  });

  it('2쪽부터는 빈 결과라 수집 루프가 1쪽에서 멈춘다', async () => {
    global.fetch = jest.fn() as never;
    await expect(
      sourceWith(['https://a.career.greetinghr.com/']).fetchLatest(2),
    ).resolves.toEqual({ received: 0, listings: [] });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
