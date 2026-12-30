import { Inject, Injectable } from '@nestjs/common';

import {
  SLACK_DELIVERY_REPOSITORY,
  SlackDeliveryListRow,
  SlackDeliveryRepositoryPort,
} from '../../slack/domain/port/slack-delivery.repository.port';
import {
  DeliveryKind,
  SlackDeliveryStatus,
  SlackDeliverySuppressReason,
} from '../../slack/domain/slack-delivery.type';
import {
  clampDeliveryListLimit,
  clampDeliveryWindowDays,
} from '../../slack/domain/slack-delivery-summary';

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
// 3분마다 도는 PR 리뷰 점검. 콘솔 보고서의 절반을 넘어 조회 한도에서 다른 보고서를 밀어낸다.
const PR_REVIEW_KIND: DeliveryKind = 'autopilot:pr-review-sweep';

export type ListDeliveriesInput = {
  status: SlackDeliveryStatus;
  suppressReason?: SlackDeliverySuppressReason;
  includePrReviews: boolean;
  days: number;
  limit: number;
};

export type ListDeliveriesResult = {
  status: SlackDeliveryStatus;
  days: number;
  limit: number;
  items: SlackDeliveryListRow[];
};

@Injectable()
export class ListDeliveriesUsecase {
  constructor(
    @Inject(SLACK_DELIVERY_REPOSITORY)
    private readonly repository: SlackDeliveryRepositoryPort,
  ) {}

  async execute(input: ListDeliveriesInput): Promise<ListDeliveriesResult> {
    const days = clampDeliveryWindowDays(input.days);
    const limit = clampDeliveryListLimit(input.limit);
    const since = new Date(Date.now() - days * MILLISECONDS_PER_DAY);
    const items = await this.repository.findByStatus({
      status: input.status,
      ...(input.suppressReason === undefined
        ? {}
        : { suppressReason: input.suppressReason }),
      ...(input.includePrReviews ? {} : { excludeKind: PR_REVIEW_KIND }),
      since,
      limit,
    });
    return { status: input.status, days, limit, items };
  }
}
