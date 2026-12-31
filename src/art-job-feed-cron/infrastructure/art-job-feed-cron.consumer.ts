import { Processor } from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { Job } from 'bullmq';

import { todayInKst } from '../../agent/vacation/domain/plain-date';
import {
  crossSourceKey,
  exclusionKey,
} from '../../art-job-feed/domain/art-job-exclusion';
import {
  ArtJobImage,
  ArtJobListing,
  ArtJobSourceName,
  ArtJobSourcePart,
  ResolvedArtJobImage,
} from '../../art-job-feed/domain/art-job-feed.type';
import { findStyleTags } from '../../art-job-feed/domain/art-job-keyword';
import { isTargetArtListing } from '../../art-job-feed/domain/art-role.filter';
import { deadlineDateOf } from '../../art-job-feed/domain/deadline';
import {
  ART_JOB_SOURCES_PORT,
  ArtJobSourcePort,
  GAME_IMAGE_RESOLVER_PORT,
  GameImageResolverPort,
  IMAGE_DOWNLOADER_PORT,
  ImageDownloaderPort,
} from '../../art-job-feed/domain/port/art-job-feed.ports';
import {
  ART_JOB_KEYWORD_REPOSITORY_PORT,
  ArtJobKeywordRepositoryPort,
} from '../../art-job-feed/domain/port/art-job-keyword.repository.port';
import {
  ART_JOB_POSTING_REPOSITORY_PORT,
  ArtJobPostingRepositoryPort,
} from '../../art-job-feed/domain/port/art-job-posting.repository.port';
import {
  ArtJobDigestItem,
  formatArtJobDigest,
  formatArtJobImageCaption,
} from '../../art-job-feed/infrastructure/art-job-feed.formatter';
import { CronIdempotencyService } from '../../common/queue/cron-idempotency.service';
import { ObservedWorkerHost } from '../../common/queue/observed-worker-host';
import { LONG_RUNNING_WORKER_OPTIONS } from '../../common/queue/worker-options.constant';
import { NotificationPublisher } from '../../notification/application/notification-publisher.service';
import { cronIncidentKey } from '../../notification/domain/notification.type';
import {
  SLACK_NOTIFIER_PORT,
  SlackNotifierPort,
} from '../../slack/domain/port/slack-notifier.port';
import { SLACK_DELIVERY_SUPPRESS_REASON } from '../../slack/domain/slack-delivery.type';
import {
  ART_JOB_FEED_CRON_QUEUE,
  ArtJobFeedCronJobData,
  ArtJobFeedRunResult,
  MAX_LIST_PAGES_PER_RUN,
  MAX_POSTINGS_PER_RUN,
} from '../domain/art-job-feed-cron.type';

const CRON_NAME = 'Art Job Feed Cron';

interface ImageCaption {
  image: ArtJobImage;
  text: string;
  altText: string;
}

// 확인된 그림만 스레드에 싣는다. 없으면 본문의 구글 검색 링크로 대신한다.
const buildImageCaption = (
  order: number,
  resolved: ResolvedArtJobImage,
): ImageCaption | null => {
  const name = resolved.representativeGame ?? resolved.gameTitle;
  if (!resolved.image || !name) {
    return null;
  }
  return {
    image: resolved.image,
    text: formatArtJobImageCaption(
      order,
      name,
      resolved.image,
      Boolean(resolved.representativeGame),
    ),
    altText: name,
  };
};
const INCIDENT_KEY = cronIncidentKey(CRON_NAME);
// 출처 하나의 실패는 회차를 실패로 돌리지 않고(나머지 출처는 보낸다) 출처별 사건으로 따로 알린다.
const sourceIncidentName = (source: ArtJobSourcePort): string => {
  return `${CRON_NAME} (${source.label})`;
};
// 출처 안의 한 곳(그리팅의 회사)만 실패하면 출처는 성공이다. 출처 사건에 섞으면 다른 회사의 성공이
// 이 실패를 해결로 닫으므로 곳별로 사건을 따로 둔다.
const partIncidentName = ({ source, part }: PartIncidentInput): string => {
  return `${CRON_NAME} (${source.label} ${part.name})`;
};
// 한 슬롯(09시·18시) 안에서만 막으면 된다 — 다음 슬롯 전에 만료되도록 9시간 미만.
const SLOT_GUARD_TTL_SECONDS = 6 * 60 * 60;
const KST_SLOT_FORMAT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

interface CollectedListings {
  received: number;
  listings: ArtJobListing[];
}

interface CollectedSource extends CollectedListings {
  parts: ArtJobSourcePart[];
}

interface PartIncidentInput {
  source: ArtJobSourcePort;
  part: ArtJobSourcePart;
}

interface ReportPartsInput {
  source: ArtJobSourcePort;
  parts: ArtJobSourcePart[];
  ownerSlackUserId: string | null;
}

// 출처별 목록을 한 줄로 엮는다 — 게시 상한(MAX_POSTINGS_PER_RUN)을 한 출처의 밀린 공고가 독차지하지 않게
// 출처를 번갈아 놓는다. 각 출처 안의 순서(최신 먼저)는 그대로다.
const interleave = (groups: ArtJobListing[][]): ArtJobListing[] => {
  const longest = Math.max(0, ...groups.map((group) => group.length));
  const merged = Array.from({ length: longest }).flatMap((_, index) => {
    const row = groups
      .filter((group) => index < group.length)
      .map((group) => group[index]);
    return row;
  });
  return merged;
};

interface OtherSourceInput {
  sources: Iterable<string> | undefined;
  own: ArtJobSourceName;
}

const isFromOtherSource = ({ sources, own }: OtherSourceInput): boolean => {
  const found = [...(sources ?? [])].some((source) => source !== own);
  return found;
};

interface ImageReplyInput {
  target: string;
  threadTs: string;
  order: number;
  item: ArtJobDigestItem;
}

// 원화·일러스트 공고(게임잡·잡코리아·그리팅) → 채널. 회차당 본문 1통(멘션 + 공고 목록), 플레이스토어 이미지는 그 스레드에.
//
// 장부 기록은 게시 **뒤에** 한다. 게시 후 기록이 실패하면 다음 회차에 한 번 더 나가고,
// 기록 후 게시가 실패하면 그 공고는 영영 안 나간다 — 중복이 유실보다 낫다.
// cron 과 수동 FETCH 를 한 워커에서 직렬화해야 게시 장부의 중복 판정이 안전하다.
@Processor(ART_JOB_FEED_CRON_QUEUE, {
  ...LONG_RUNNING_WORKER_OPTIONS,
  concurrency: 1,
})
export class ArtJobFeedCronConsumer extends ObservedWorkerHost {
  private readonly logger = new Logger(ArtJobFeedCronConsumer.name);

  constructor(
    @Inject(ART_JOB_SOURCES_PORT)
    private readonly sources: ArtJobSourcePort[],
    @Inject(GAME_IMAGE_RESOLVER_PORT)
    private readonly imageResolver: GameImageResolverPort,
    @Inject(IMAGE_DOWNLOADER_PORT)
    private readonly imageDownloader: ImageDownloaderPort,
    @Inject(ART_JOB_POSTING_REPOSITORY_PORT)
    private readonly repository: ArtJobPostingRepositoryPort,
    @Inject(SLACK_NOTIFIER_PORT)
    private readonly slackNotifier: SlackNotifierPort,
    private readonly cronIdempotency: CronIdempotencyService,
    @Inject(ART_JOB_KEYWORD_REPOSITORY_PORT)
    private readonly keywordRepository: ArtJobKeywordRepositoryPort,
    @Optional()
    private readonly notificationPublisher?: NotificationPublisher,
  ) {
    super();
  }

  async process(job: Job<ArtJobFeedCronJobData>): Promise<ArtJobFeedRunResult> {
    const { target, ownerSlackUserId } = job.data;
    try {
      const result = await this.run(job);
      this.notificationPublisher?.publishRecovery(INCIDENT_KEY);
      return result;
    } catch (error) {
      this.logger.error(`${CRON_NAME} 실패 (target=${target})`, error);
      this.notifyOwnerFailure(ownerSlackUserId, error);
      throw error;
    }
  }

  private async run(
    job: Job<ArtJobFeedCronJobData>,
  ): Promise<ArtJobFeedRunResult> {
    const { target, mentionUserId, trigger, ownerSlackUserId } = job.data;
    const keywords = await this.keywordRepository.load();
    const collected = await this.collectAll(ownerSlackUserId);

    const notifiedSources = await this.repository.findNotifiedSourcesByKey();
    // 같은 공고가 여러 출처에 올라온 경우만 거른다 — 이번 회차에 다른 출처가 먼저 잡았거나, 다른 출처로 이미 보냈으면
    // 건너뛴다. 같은 출처 안의 같은 제목(새 번호 재등록)은 예전처럼 따로 보낸다.
    const sourceByKeyThisRun = new Map<string, ArtJobSourceName>();
    const targets = collected.listings.filter((listing) => {
      if (!isTargetArtListing({ listing, keywords })) {
        return false;
      }
      const key = crossSourceKey(listing);
      const takenThisRun = sourceByKeyThisRun.get(key);
      const sentElsewhere = isFromOtherSource({
        sources: notifiedSources.get(key),
        own: listing.source,
      });
      const takenElsewhere = isFromOtherSource({
        sources: takenThisRun ? [takenThisRun] : [],
        own: listing.source,
      });
      if (sentElsewhere || takenElsewhere) {
        return false;
      }
      sourceByKeyThisRun.set(key, listing.source);
      return true;
    });
    const isFirstRun = await this.repository.isEmpty();
    const known = await this.repository.findKnownSourceIds(
      targets.map((listing) => listing.sourceId),
    );
    const excluded = await this.repository.findExcludedKeys();
    const unseen = targets.filter((listing) => {
      return !known.has(listing.sourceId);
    });
    // 받는 사람이 「관심 없음」으로 뺀 공고가 새 번호로 다시 올라온 것. 장부에 남기지 않고 매 회차 거른다.
    const fresh = unseen.filter((listing) => {
      return !excluded.has(exclusionKey(listing.company, listing.title));
    });
    const toPost = fresh.slice(0, MAX_POSTINGS_PER_RUN);
    if (isFirstRun) {
      // 첫 실행에 목록을 다 쏟지 않는다. 최신 상한만 보내고 나머지는 보류(SEED)로 적어 둔다 — 보류분은
      // findKnownSourceIds 가 안 본 것으로 돌려줘 다음 회차들이 상한 안에서 보낸다.
      await this.repository.markSeeded(fresh.slice(MAX_POSTINGS_PER_RUN));
    }

    const stats = `수신 ${collected.received} · 파싱 ${collected.listings.length} · 대상 ${targets.length} · 신규 ${fresh.length} · 제외 ${unseen.length - fresh.length}`;
    this.logger.log(`${CRON_NAME} — ${stats} · 게시 ${toPost.length}`);
    const slotKey =
      trigger === 'MANUAL'
        ? `cron:${ART_JOB_FEED_CRON_QUEUE}:${target}:manual:${job.id}`
        : `cron:${ART_JOB_FEED_CRON_QUEUE}:${target}:${KST_SLOT_FORMAT.format(new Date())}`;
    if (toPost.length === 0) {
      // 이미 게시한 슬롯의 재처리는 방금 올린 공고가 장부에 있어 0건으로 보일 뿐 빈 회차가 아니다.
      const alreadyPosted = await this.cronIdempotency.isDone(slotKey);
      if (!alreadyPosted) {
        await this.recordNoNew({ target, stats });
      }
      return { kind: 'NO_NEW' };
    }
    const firstRun = await this.cronIdempotency.acquireOnce(
      slotKey,
      SLOT_GUARD_TTL_SECONDS,
    );
    if (!firstRun) {
      this.logger.warn(`${CRON_NAME} 중복 발송 차단 — 이 슬롯은 이미 처리됨`);
      return { kind: 'SLOT_TAKEN' };
    }
    try {
      await this.postDigest(target, mentionUserId, toPost, keywords.style);
      return { kind: 'POSTED', count: toPost.length };
    } catch (error) {
      // 가드를 쥔 채 실패하면 BullMQ 재시도가 "이미 처리됨" 으로 성공 처리돼 공고가 빠진다.
      // 이미 나간 공고는 장부(markNotified)가 막으므로, 가드를 풀어도 중복 게시는 생기지 않는다.
      await this.cronIdempotency.release(slotKey);
      throw error;
    }
  }

  // 빈 회차를 원장에 남기지 않으면 "새 공고가 없었다" 와 "수집이 안 돌았다" 를 가를 수 없다(2026-11-16 —
  // 11/14 09:00 이후 원장이 비어 이대리가 이유를 답하지 못했다). 기록 실패는 잃는 본문이 없어 회차를 실패로 돌리지 않는다.
  private async recordNoNew({
    target,
    stats,
  }: {
    target: string;
    stats: string;
  }): Promise<void> {
    try {
      await this.slackNotifier.recordSuppressedDelivery({
        kind: 'art-job-feed',
        target,
        text: `새 원화 공고 없음 — ${stats}`,
        reason: SLACK_DELIVERY_SUPPRESS_REASON.EMPTY,
      });
    } catch (error) {
      this.logger.warn(
        `${CRON_NAME} 빈 회차 원장 기록 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async postDigest(
    target: string,
    mentionUserId: string | null,
    toPost: ArtJobListing[],
    styleTerms: string[],
  ): Promise<void> {
    const items: ArtJobDigestItem[] = [];
    for (const listing of toPost) {
      let body = '';
      try {
        body = await this.sourceOf(listing).fetchPostingBody(listing);
      } catch (error) {
        this.logger.warn(
          `${CRON_NAME} 공고 본문 조회 실패 — ${listing.sourceId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      items.push({
        listing,
        resolved: await this.imageResolver.resolve(listing),
        styleTags: findStyleTags(styleTerms, `${listing.title}\n${body}`),
      });
    }
    // 라벨·버튼·장부 마감일이 같은 "오늘"을 기준으로 계산되게 한 번만 잡는다.
    const today = todayInKst(new Date());
    const { ts } = await this.slackNotifier.postMessage({
      kind: 'art-job-feed',
      target,
      ...formatArtJobDigest({ items, mentionUserId, today }),
      // 공고 링크 미리보기는 사이트 공통 로고라 정보가 없고 메시지만 길어진다.
      unfurlLinks: false,
    });
    for (const item of items) {
      await this.repository.markNotified({
        ...item,
        deadlineDate: deadlineDateOf(item.listing.deadlineText, today),
      });
    }
    if (!ts) {
      return;
    }
    for (const [index, item] of items.entries()) {
      await this.replyWithImage({
        target,
        threadTs: ts,
        order: index + 1,
        item,
      });
    }
  }

  private sourceOf(listing: ArtJobListing): ArtJobSourcePort {
    const found = this.sources.find((source) => source.name === listing.source);
    if (!found) {
      throw new Error(`등록되지 않은 공고 출처: ${listing.source}`);
    }
    return found;
  }

  // 출처 하나가 실패해도 나머지는 보낸다 — 실패한 출처만 그 출처 이름으로 알린다. 전부 실패하면 회차 실패.
  private async collectAll(
    ownerSlackUserId: string | null,
  ): Promise<CollectedListings> {
    const collectedBySource: CollectedListings[] = [];
    const failures: unknown[] = [];
    for (const source of this.sources) {
      const incidentKey = cronIncidentKey(sourceIncidentName(source));
      try {
        const { parts, ...collected } = await this.collect(source);
        collectedBySource.push(collected);
        this.notificationPublisher?.publishRecovery(incidentKey);
        this.reportParts({ source, parts, ownerSlackUserId });
      } catch (error) {
        failures.push(error);
        this.logger.error(`${CRON_NAME} ${source.label} 수집 실패`, error);
        this.notifyOwnerFailure(ownerSlackUserId, error, {
          cronName: sourceIncidentName(source),
          incidentKey,
        });
      }
    }
    if (this.sources.length > 0 && failures.length === this.sources.length) {
      throw failures[0];
    }
    const received = collectedBySource.reduce((sum, collected) => {
      const total = sum + collected.received;
      return total;
    }, 0);
    const listings = interleave(
      collectedBySource.map((collected) => collected.listings),
    );
    return { received, listings };
  }

  private reportParts({
    source,
    parts,
    ownerSlackUserId,
  }: ReportPartsInput): void {
    for (const part of parts) {
      const cronName = partIncidentName({ source, part });
      const incidentKey = cronIncidentKey(cronName);
      if (part.error === null) {
        this.notificationPublisher?.publishRecovery(incidentKey);
        continue;
      }
      this.notifyOwnerFailure(ownerSlackUserId, part.error, {
        cronName,
        incidentKey,
      });
    }
  }

  private async collect(source: ArtJobSourcePort): Promise<CollectedSource> {
    let received = 0;
    const parts: ArtJobSourcePart[] = [];
    const bySourceId = new Map<string, ArtJobListing>();
    for (let page = 1; page <= MAX_LIST_PAGES_PER_RUN; page += 1) {
      const result = await source.fetchLatest(page);
      received += result.received;
      parts.push(...(result.parts ?? []));
      // 행은 받았는데 파싱이 0 이면 그 쪽의 마크업이 바뀐 것이다. 목록 끝으로 오인해 멈추면 앞 쪽에서 모은
      // 공고 때문에 경보가 울리지 않아 뒤쪽 공고를 조용히 놓친다(#855 리뷰). 조용히 "새 공고 없음" 으로
      // 끝나면 몇 주가 지나도 아무도 모른다.
      if (result.received > 0 && result.listings.length === 0) {
        throw new Error(
          `${source.label} 목록 ${page}쪽 ${result.received}행을 받았지만 파싱 0건 — 마크업 변경 의심`,
        );
      }
      let added = 0;
      for (const listing of result.listings) {
        if (!bySourceId.has(listing.sourceId)) {
          bySourceId.set(listing.sourceId, listing);
          added += 1;
        }
      }
      // 빈 쪽이나 이미 본 공고만 돌려주는 쪽(마지막 쪽을 되풀이하는 경우)이면 끝까지 읽은 것이다.
      if (added === 0) {
        break;
      }
    }
    return { received, listings: [...bySourceId.values()], parts };
  }

  // 이미지 실패는 본문에 영향이 없다 — 이미 목록은 나갔고 스레드 그림만 빠진다.
  private async replyWithImage({
    target,
    threadTs,
    order,
    item,
  }: ImageReplyInput): Promise<void> {
    const { listing, resolved } = item;
    const caption = buildImageCaption(order, resolved);
    if (!caption) {
      return;
    }
    try {
      const downloaded = await this.imageDownloader.download(caption.image.url);
      const { fileId } = await this.slackNotifier.uploadImageFile({
        png: downloaded.buffer,
        filename: downloaded.filename,
        title: caption.altText,
      });
      await this.slackNotifier.postMessage({
        kind: 'art-job-feed',
        target,
        threadTs,
        text: caption.text,
        image: { fileId, altText: caption.altText },
      });
    } catch (error) {
      this.logger.warn(
        `${CRON_NAME} 스레드 이미지 실패 — ${listing.sourceId}, url=${caption.image.url}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private notifyOwnerFailure(
    ownerSlackUserId: string | null,
    error: unknown,
    incident: { cronName: string; incidentKey: string } = {
      cronName: CRON_NAME,
      incidentKey: INCIDENT_KEY,
    },
  ): void {
    if (!this.notificationPublisher || !ownerSlackUserId) {
      return;
    }
    this.notificationPublisher.publishCronFailure({
      cronName: incident.cronName,
      incidentKey: incident.incidentKey,
      ownerSlackUserId,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
}
