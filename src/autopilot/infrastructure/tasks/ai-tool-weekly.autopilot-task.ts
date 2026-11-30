import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { AgentSucceededCountRow } from '../../../agent-run/domain/port/agent-run.repository.port';
import {
  AiWeeklyCompanyScope,
  isCompanyRepo,
  parseAiWeeklyCompanyScope,
} from '../../../ai-tool-weekly/domain/ai-weekly-company';
import { parseAiWeeklyMetrics } from '../../../ai-tool-weekly/domain/ai-weekly-metrics.parser';
import {
  AiWeeklyPeriod,
  resolveAiWeeklyPeriod,
} from '../../../ai-tool-weekly/domain/ai-weekly-period';
import { AiWeeklyMetricsRunner } from '../../../ai-tool-weekly/infrastructure/ai-weekly-metrics.runner';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
} from '../../../github/domain/port/github-client.port';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  AiWeeklyHumanizerRuns,
  AiWeeklyPullRequests,
  formatAiToolWeekly,
} from '../../../slack/format/ai-tool-weekly.formatter';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';

interface SucceededOfInput {
  rows: AgentSucceededCountRow[];
  agentType: AgentType;
}

@Injectable()
export class AiToolWeeklyAutopilotTask implements AutopilotTask {
  readonly id = 'ai-tool-weekly';
  private readonly logger = new Logger(AiToolWeeklyAutopilotTask.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly runner: AiWeeklyMetricsRunner,
    @Inject(GITHUB_CLIENT_PORT) private readonly github: GithubClientPort,
    private readonly agentRunService: AgentRunService,
  ) {}

  async run(context: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    if (!this.configService.get<string>('AUTOPILOT_HARNESS_TARGET')?.trim()) {
      this.logger.log('AI 도구 주간 점검 비활성');
      return { skip: true };
    }
    const period = resolveAiWeeklyPeriod(context.firedAtKst);
    const company = parseAiWeeklyCompanyScope({
      orgRaw: this.configService.get<string>('COMPANY_GITHUB_ORG'),
      pathKeywordsRaw: this.configService.get<string>('COMPANY_PATH_KEYWORDS'),
    });
    if (!company.org) {
      this.logger.warn('COMPANY_GITHUB_ORG 미설정 — 회사 작업을 가르지 않음');
    }
    const pullRequests = await this.readPullRequests(period, company);
    const raw = await this.runner.run({ period, company });
    const { metrics, droppedNameCount } = parseAiWeeklyMetrics(raw);
    if (droppedNameCount > 0) {
      this.logger.warn(`이름 검증 탈락 ${droppedNameCount}건`);
    }
    const humanizerRuns = await this.countHumanizerRuns(period);
    const formatted = formatAiToolWeekly({
      period,
      metrics,
      pullRequests,
      humanizerRuns,
    });
    return {
      skip: false,
      summaryText: formatted.summary,
      detailText: formatted.detail,
    };
  }

  // 윤문은 대부분 이대리 HUMANIZER 가 돌린다. 스킬 호출만 세면 윤문을 안 쓰는 것처럼 보인다.
  // 끝 시각을 받는 집계가 없어 since 이후 건수에서 until 이후 건수를 뺀다.
  private async countHumanizerRuns(
    period: AiWeeklyPeriod,
  ): Promise<AiWeeklyHumanizerRuns> {
    try {
      const [fromSince, fromUntil] = await Promise.all([
        this.agentRunService.countSucceededSince({ since: period.since }),
        this.agentRunService.countSucceededSince({ since: period.until }),
      ]);
      const count =
        succeededOf({ rows: fromSince, agentType: AgentType.HUMANIZER }) -
        succeededOf({ rows: fromUntil, agentType: AgentType.HUMANIZER });
      return { status: 'ok', count };
    } catch {
      this.logger.warn('HUMANIZER 실행 수 조회 실패');
      return { status: 'error' };
    }
  }

  private async readPullRequests(
    period: AiWeeklyPeriod,
    companyScope: AiWeeklyCompanyScope,
  ): Promise<AiWeeklyPullRequests> {
    const author = this.configService
      .get<string>('IMPACT_REPORT_GITHUB_AUTHOR')
      ?.trim();
    if (!author) {
      return { status: 'error' };
    }
    try {
      const results = await this.github.listAuthorMergedPullRequestsSince({
        repo: null,
        author,
        sinceIsoDate: toSearchDateTime(period.since),
        untilIsoDate: toSearchDateTime(new Date(period.until.getTime() - 1000)),
        limit: 100,
        throwOnDetailFailure: true,
      });
      const included = results.filter(
        (item) => item.mergedAt && new Date(item.mergedAt) < period.until,
      );
      const company = included.filter((item) =>
        isCompanyRepo({ repo: item.repo, scope: companyScope }),
      ).length;
      return {
        status: 'ok',
        company,
        personal: included.length - company,
        truncated: results.length >= 100,
      };
    } catch {
      this.logger.warn('머지 PR 조회 실패');
      return { status: 'error' };
    }
  }
}

const succeededOf = ({ rows, agentType }: SucceededOfInput): number =>
  rows.find((row) => row.agentType === agentType)?.succeeded ?? 0;

// GitHub 검색어에 넣는 시각. Octokit 은 검색어의 '+' 를 인코딩하지 않아 '+09:00' 이 공백으로 읽히고
// 결과가 0건이 된다(2026-11-10 첫 발송). 그래서 오프셋 없이 UTC Z 형식으로 넘긴다.
const toSearchDateTime = (date: Date): string => {
  const iso = date.toISOString();
  return `${iso.slice(0, 19)}Z`;
};
