import { stubOf } from '../../../common/testing/stub.helper';
import { BuildWeeklyInsightReportUsecase } from '../../../instagram/application/build-weekly-insight-report.usecase';
import { WeeklyInsightReport } from '../../../instagram/application/weekly-insight-report';
import { ReportRendererPort } from '../../../paper-trading/domain/port/report-renderer.port';
import { ReelsInsightsWeeklyAutopilotTask } from './reels-insights-weekly.autopilot-task';

const REPORT: WeeklyInsightReport = {
  summaryText:
    '📊 스킬쟁이 지난주(11/30~12/6): 최근 12편 중 도달 500+ 0편 (목표 3편) · 팔로워 2명 (+0)',
  detailText:
    '[지난주 릴스 1편]\n11/30 「도구 전략을 다시 짜요」 조회 126 · 도달 113',
  table: {
    range: '11/30~12/6',
    reels: [
      {
        day: '11/30',
        title: '<도구>',
        format: 'v4',
        views: 126,
        reach: 113,
        skipRate: 77,
        shares: 0,
        saved: 0,
        basis: '7일 뒤',
        note: '',
        topReach: true,
      },
    ],
    storyLine: null,
    comparisonTitle: '형식별 비교 · 7일 값이 쌓인 영상이 아직 없어요',
    comparison: [],
  },
};

const taskWith = (
  report: WeeklyInsightReport | null,
  render: ReportRendererPort['render'],
) =>
  new ReelsInsightsWeeklyAutopilotTask(
    stubOf<BuildWeeklyInsightReportUsecase>({
      execute: jest.fn().mockResolvedValue(report),
    }),
    { render },
  );

describe('ReelsInsightsWeeklyAutopilotTask', () => {
  it('요약은 메인, 편별 표는 그림으로 스레드에 붙인다', async () => {
    const render = jest.fn().mockResolvedValue(Buffer.from('png'));

    const result = await taskWith(REPORT, render).run();

    expect(result).toEqual({
      skip: false,
      summaryText: REPORT.summaryText,
      detailImage: {
        png: Buffer.from('png'),
        filename: 'reels-weekly-11-30~12-6.png',
        title: '스킬쟁이 릴스 지난주 표 (11/30~12/6)',
        fallbackText: REPORT.detailText,
      },
    });
    const { html } = render.mock.calls[0][0];
    expect(html).toContain('&lt;도구&gt;');
  });

  it('그림을 못 만들면 같은 표를 글로 스레드에 싣는다', async () => {
    const render = jest.fn().mockRejectedValue(new Error('chromium'));

    await expect(taskWith(REPORT, render).run()).resolves.toEqual({
      skip: false,
      summaryText: REPORT.summaryText,
      detailText: REPORT.detailText,
    });
  });

  it('지난주 게시가 없으면 보내지 않는다', async () => {
    await expect(taskWith(null, jest.fn()).run()).resolves.toEqual({
      skip: true,
    });
  });
});
