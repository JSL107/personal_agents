import { Inject, Injectable } from '@nestjs/common';

import {
  SCREENING_HISTORY_REPOSITORY_PORT,
  ScreeningHistoryRepositoryPort,
} from '../domain/port/screening-history.repository.port';
import { SCREENING_OUTCOME_HORIZONS } from '../domain/screening-outcome';
import {
  buildScorecardHorizon,
  ScreeningScorecardHorizon,
  SelectionGapSummary,
} from '../domain/screening-scorecard';

// "최근 7일 새로 판정된 건수" 를 세는 창. 주 경계를 계산하지 않고 고정 7일을 쓴다 —
// 카드가 주 1회 발화하므로 결과가 같고, 경계 계산이 없으면 어긋날 자리도 없다.
const NEWLY_SCORED_WINDOW_DAYS = 7;

export interface BuildScreeningScorecardOptions {
  asOf: Date;
}

export interface FindSelectionGapInput {
  strategy: string;
  horizonDays: number;
  // 이 시점까지 확정된 성적만 쓴다 (look-ahead 차단).
  asOfMax: Date;
}

export interface BuildScreeningScorecardResult {
  asOf: Date;
  horizons: ScreeningScorecardHorizon[];
}

// 회차에 실린 종목의 사후 성적을 "산 것 / 안 산 것" 으로 갈라 세운다. 표는 누적이고,
// 표본이 늘고 있는지는 지평별 신규 건수로 따로 적는다 — 누적만 적으면 채점이 멈춘 것과
// 표본이 원래 그만큼인 것을 구분할 수 없다.
//
// 지평은 표본이 없어도 목록에서 빼지 않는다. 빼면 20거래일 축이 카드에서 조용히
// 사라져, 아직 안 온 것과 채점이 고장난 것을 읽는 사람이 가릴 수 없다.
@Injectable()
export class BuildScreeningScorecardUsecase {
  constructor(
    @Inject(SCREENING_HISTORY_REPOSITORY_PORT)
    private readonly repository: ScreeningHistoryRepositoryPort,
  ) {}

  async execute(
    options: BuildScreeningScorecardOptions,
  ): Promise<BuildScreeningScorecardResult> {
    // 창을 양끝에서 닫는다. 위가 열려 있으면 다음 회차의 창과 겹쳐 같은 판정이 두 주에
    // 걸쳐 세어진다.
    //
    // 하한을 `asOf - 7일` 로 두면 그 자리가 **전주 금요일 자정**이 되는데, 채점은 평일
    // 19:00 KST(10:00 UTC) 에 돌고 카드는 금 20:20 KST(11:20 UTC) 에 발화한다. 즉 전주
    // 금요일 판정분(10:00 UTC)이 전주 카드에도 이번 주 카드에도 들어간다. `asOf` 를
    // 포함해 7일이 되도록 하한을 하루 당기고 상한을 다음 날 자정으로 닫는다.
    const since = new Date(options.asOf);
    since.setUTCDate(since.getUTCDate() - (NEWLY_SCORED_WINDOW_DAYS - 1));
    const until = new Date(options.asOf);
    until.setUTCDate(until.getUTCDate() + 1);

    const horizons: ScreeningScorecardHorizon[] = [];
    for (const horizonDays of SCREENING_OUTCOME_HORIZONS) {
      horizons.push(
        buildScorecardHorizon({
          horizonDays,
          rows: await this.repository.findScorecardRows(horizonDays),
          newlyScoredCount: await this.repository.countScoredBetween(
            horizonDays,
            since,
            until,
          ),
          pendingRunCount:
            await this.repository.countRunsPendingOutcome(horizonDays),
        }),
      );
    }
    return { asOf: options.asOf, horizons };
  }

  // 주간 카드와 같은 계산(`perRunGap`)으로 한 전략의 선택 격차만 꺼낸다. 같은 이름의 숫자가
  // 카드와 프롬프트에서 다르게 나오지 않도록 계산을 따로 두지 않는다.
  async findSelectionGap(
    input: FindSelectionGapInput,
  ): Promise<SelectionGapSummary> {
    const horizon = buildScorecardHorizon({
      horizonDays: input.horizonDays,
      rows: await this.repository.findScorecardRows(input.horizonDays, {
        horizonTradeDateMax: input.asOfMax,
      }),
      newlyScoredCount: 0,
      pendingRunCount: 0,
    });
    const found = horizon.strategies.find(
      (strategy) => strategy.strategy === input.strategy,
    );
    return {
      horizonDays: input.horizonDays,
      gapPct: found?.gapPct ?? null,
      gapRunCount: found?.gapRunCount ?? 0,
    };
  }
}
