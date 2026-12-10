import { Job } from 'bullmq';

import { ReviewPullRequestUsecase } from '../../agent/code-reviewer/application/review-pull-request.usecase';
import { PullRequestReview } from '../../agent/code-reviewer/domain/code-reviewer.type';
import { stubOf } from '../../common/testing/stub.helper';
import { SlackService } from '../../slack/slack.service';
import { CodeReviewerJobData } from '../domain/webhook.type';
import { WebhookCodeReviewerConsumer } from './code-reviewer.consumer';

const review: PullRequestReview = {
  summary: '로그인 수정',
  riskLevel: 'high',
  mustFix: ['토큰 검증이 빠졌습니다. 상세 secret=abc'],
  niceToHave: [],
  missingTests: [],
  reviewCommentDrafts: [
    { file: 'src/auth.ts', line: 12, body: 'https://user:pass@example.com' },
  ],
  approvalRecommendation: 'request_changes',
  findings: [],
};

describe('WebhookCodeReviewerConsumer', () => {
  const execute = jest.fn().mockResolvedValue({
    result: review,
    agentRunId: 1,
    prTitle: '로그인 버튼 고치기',
  });
  const postMessage = jest.fn().mockResolvedValue({ ts: '123.456' });
  const consumer = new WebhookCodeReviewerConsumer(
    stubOf<ReviewPullRequestUsecase>({ execute }),
    stubOf<SlackService>({ postMessage }),
  );
  const job = {
    data: { prRef: 'owner/repo#3', slackUserId: 'U1' },
  } as Job<CodeReviewerJobData>;

  beforeEach(() => {
    jest.clearAllMocks();
    postMessage.mockResolvedValue({ ts: '123.456' });
  });

  it('쉬운 본문을 먼저 보내고 지적 원문은 같은 스레드의 AI 블록으로 보낸다', async () => {
    await consumer.process(job);

    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        target: 'U1',
        text: expect.stringContaining('꼭 고칠 것 1개'),
      }),
    );
    expect(postMessage.mock.calls[0][0].text).toContain(
      '*로그인 버튼 고치기 리뷰*',
    );
    expect(postMessage.mock.calls[0][0].text).toContain(
      '_실행 번호 `1` (다시 돌리기·의견 남기기에 써요)_',
    );
    expect(postMessage.mock.calls[0][0].text).not.toContain('secret=abc');
    expect(postMessage.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        threadTs: '123.456',
        text: expect.stringContaining('AI에 맡길 때'),
      }),
    );
    expect(postMessage.mock.calls[1][0].text).toContain('로그인 버튼 고치기');
    expect(postMessage.mock.calls[1][0].text).toContain('src/auth.ts:12');
    expect(postMessage.mock.calls[1][0].text).not.toContain('user:pass@');
  });

  it('AI 스레드 전송 실패는 최상위 메시지로 재전송한다', async () => {
    postMessage
      .mockResolvedValueOnce({ ts: '123.456' })
      .mockRejectedValueOnce(new Error('thread failed'));

    await expect(consumer.process(job)).resolves.toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(postMessage.mock.calls[2][0]).toEqual(
      expect.objectContaining({
        target: 'U1',
        text: expect.stringContaining('AI에 맡길 때'),
      }),
    );
    expect(postMessage.mock.calls[2][0]).not.toHaveProperty('threadTs');
  });

  it('AI 블록의 두 전송이 모두 실패하면 error 로그를 남긴다', async () => {
    const error = jest
      .spyOn(
        (
          consumer as never as {
            logger: { error: (...args: unknown[]) => void };
          }
        ).logger,
        'error',
      )
      .mockImplementation();
    postMessage
      .mockResolvedValueOnce({ ts: '123.456' })
      .mockRejectedValueOnce(new Error('thread failed'))
      .mockRejectedValueOnce(new Error('fallback failed'));
    await expect(consumer.process(job)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('AI 블록 전송 실패'),
    );
  });

  it('본문 발송에 ts가 없어도 AI 블록을 최상위로 보낸다', async () => {
    postMessage.mockResolvedValueOnce({ ts: undefined });
    await consumer.process(job);
    expect(postMessage.mock.calls[1][0]).not.toHaveProperty('threadTs');
    expect(postMessage.mock.calls[1][0].text).toContain('AI에 맡길 때');
  });
});
