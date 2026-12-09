import { Inject, Injectable, Logger } from '@nestjs/common';

import { BuildWeeklyInsightReportUsecase } from '../../../instagram/application/build-weekly-insight-report.usecase';
import { WeeklyInsightTable } from '../../../instagram/application/weekly-insight-report';
import {
  buildWeeklyInsightHtml,
  WEEKLY_REPORT_WIDTH_PX,
} from '../../../instagram/infrastructure/weekly-insight-report.html';
import {
  REPORT_RENDERER_PORT,
  ReportRendererPort,
} from '../../../paper-trading/domain/port/report-renderer.port';
import {
  AutopilotTask,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';

// 월요일 아침 스킬쟁이 릴스 주간 리포트. 숫자만 보여 주고 판단은 사람이 한다.
// 요약은 메인 메시지, 편별 표는 투자 리포트와 같은 렌더러로 그린 그림을 스레드에 붙인다.
@Injectable()
export class ReelsInsightsWeeklyAutopilotTask implements AutopilotTask {
  readonly id = 'reels-insights-weekly';
  private readonly logger = new Logger(ReelsInsightsWeeklyAutopilotTask.name);

  constructor(
    private readonly buildReport: BuildWeeklyInsightReportUsecase,
    @Inject(REPORT_RENDERER_PORT)
    private readonly renderer: ReportRendererPort,
  ) {}

  async run(): Promise<AutopilotTaskResult> {
    const report = await this.buildReport.execute();
    if (!report) {
      return { skip: true };
    }
    const png = await this.renderTable(report.table);
    if (!png) {
      // 그림을 못 만들면 같은 표를 글로 싣는다 — 요약만으로는 편별 숫자를 볼 수 없다.
      return {
        skip: false,
        summaryText: report.summaryText,
        detailText: report.detailText,
      };
    }
    return {
      skip: false,
      summaryText: report.summaryText,
      detailImage: {
        png,
        filename: `reels-weekly-${report.table.range.replaceAll('/', '-')}.png`,
        title: `스킬쟁이 릴스 지난주 표 (${report.table.range})`,
        // 업로드가 실패해도 편별 숫자가 남게 같은 표를 글로 준다.
        fallbackText: report.detailText,
      },
    };
  }

  // Chromium 렌더는 실패할 수 있다(메모리·실행 파일). 그 실패로 리포트 전체를 죽이지 않는다.
  private async renderTable(table: WeeklyInsightTable): Promise<Buffer | null> {
    try {
      return await this.renderer.render({
        html: buildWeeklyInsightHtml(table),
        widthPx: WEEKLY_REPORT_WIDTH_PX,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`주간 리포트 표 그림 실패, 글로 대신 보냄: ${message}`);
      return null;
    }
  }
}
