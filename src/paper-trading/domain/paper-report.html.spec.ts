import { EquityCurveChart } from './equity-curve';
import { buildPaperReportHtml } from './paper-report.html';

const points = (values: number[]) =>
  values.map((valuePercent, index) => ({
    tradeDate: `2026-12-${String(index + 1).padStart(2, '0')}`,
    valuePercent,
  }));

describe('buildPaperReportHtml', () => {
  it('계좌 둘과 지수가 있는 곡선(음수 수익률 포함)을 그린다', () => {
    const chart: EquityCurveChart = {
      lines: [
        {
          label: 'LONG_TERM',
          kind: 'ACCOUNT',
          points: points([0, 1.5, -2.2, -5.8, -3.1, 4.4, 7.9]),
        },
        {
          label: 'SWING',
          kind: 'ACCOUNT',
          points: points([0, -1, -3.5, -8.25, -6, -1.2, 2.3]),
        },
        {
          label: 'KOSPI',
          kind: 'BENCHMARK',
          points: points([0, 0.4, 0.2, -0.9, 0.5, 1.1, 1.6]),
        },
      ],
      minPercent: -9,
      maxPercent: 9,
      firstTradeDate: '2026-12-01',
      lastTradeDate: '2026-12-07',
      benchmarkOmittedReason: null,
      truncatedAccounts: [],
      benchmarkLastTradeDate: '2026-12-07',
    };

    expect(
      buildPaperReportHtml({ chart, asOf: '2026-12-07' }),
    ).toMatchSnapshot();
  });

  it('곡선이 비고 안내문이 모두 붙는 경우를 그린다', () => {
    const chart: EquityCurveChart = {
      lines: [],
      minPercent: -2,
      maxPercent: 2,
      firstTradeDate: null,
      lastTradeDate: null,
      benchmarkOmittedReason: '지수 종가가 조회되지 않았다',
      truncatedAccounts: ['LONG_TERM', 'SWING'],
      benchmarkLastTradeDate: null,
    };

    expect(
      buildPaperReportHtml({ chart, asOf: '2026-12-07' }),
    ).toMatchSnapshot();
  });

  it('하루짜리 곡선과 지수 종료일이 다른 경우를 그린다', () => {
    const chart: EquityCurveChart = {
      lines: [
        {
          label: 'LONG_TERM',
          kind: 'ACCOUNT',
          points: [{ tradeDate: '2026-12-03', valuePercent: 0 }],
        },
        {
          label: 'KOSPI',
          kind: 'BENCHMARK',
          points: [{ tradeDate: '2026-12-02', valuePercent: 0 }],
        },
      ],
      minPercent: -2,
      maxPercent: 2,
      firstTradeDate: '2026-12-03',
      lastTradeDate: '2026-12-03',
      benchmarkOmittedReason: null,
      truncatedAccounts: [],
      benchmarkLastTradeDate: '2026-12-02',
    };

    expect(
      buildPaperReportHtml({ chart, asOf: '2026-12-03' }),
    ).toMatchSnapshot();
  });

  it('같은 높이로 겹치는 끝 라벨과 넓은 값 범위를 그린다', () => {
    const chart: EquityCurveChart = {
      lines: [
        {
          label: 'LONG_TERM',
          kind: 'ACCOUNT',
          points: points([0, 20, 45, 80, 120, 95, 110]),
        },
        {
          label: 'SWING',
          kind: 'ACCOUNT',
          points: points([0, 20, 45, 80, 120, 95, 110]),
        },
        {
          label: 'OTHER <b>',
          kind: 'ACCOUNT',
          points: points([0, 3, 2, 1, 0, -1, -2]),
        },
      ],
      minPercent: -5,
      maxPercent: 125,
      firstTradeDate: '2026-12-01',
      lastTradeDate: '2026-12-07',
      benchmarkOmittedReason: null,
      truncatedAccounts: [],
      benchmarkLastTradeDate: null,
    };

    expect(
      buildPaperReportHtml({ chart, asOf: '2026-12-07' }),
    ).toMatchSnapshot();
  });
});
