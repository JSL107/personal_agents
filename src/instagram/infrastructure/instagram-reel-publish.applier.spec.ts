import { createHash } from 'crypto';
import { readFile } from 'fs/promises';

import { PreviewAction } from '../../preview-gate/domain/preview-action.type';
import { InstagramException } from '../domain/instagram.exception';
import { InstagramErrorCode } from '../domain/instagram-error-code.enum';
import {
  InstagramPost,
  InstagramPostField,
  InstagramPostStatus,
} from '../domain/instagram-post.type';
import { InstagramPostRepositoryPort } from '../domain/port/instagram-post.repository.port';
import {
  ContainerStatusCode,
  MetaGraphPort,
} from '../domain/port/meta-graph.port';
import { PublicVideoHostPort } from '../domain/port/public-video-host.port';
import {
  InstagramReelPublishApplier,
  isSamePost,
} from './instagram-reel-publish.applier';

jest.mock('fs/promises', () => ({ readFile: jest.fn() }));

const video = Buffer.from('video');
const payload = {
  reelKey: '2026-11-05/ai',
  field: InstagramPostField.AI,
  title: 'title',
  videoPath: '/video',
  videoSha256: createHash('sha256').update(video).digest('hex'),
  videoBytes: 5,
  caption: 'caption',
  durationSec: 10,
};
const preview = { id: 'card', payload } as PreviewAction;
const post = (): InstagramPost => ({
  ...payload,
  field: InstagramPostField.AI,
  previewActionId: 'card',
  id: 'post',
  containerId: null,
  containerCreatedAt: null,
  uploadedAt: null,
  publishAttemptedAt: null,
  mediaId: null,
  permalink: null,
  status: InstagramPostStatus.PENDING,
  lastError: null,
  publishedAt: null,
  features: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe('InstagramReelPublishApplier', () => {
  let row: InstagramPost;
  let repository: jest.Mocked<InstagramPostRepositoryPort>;
  let graph: jest.Mocked<MetaGraphPort>;
  let close: jest.Mock;
  let videoHost: jest.Mocked<PublicVideoHostPort>;
  let applier: InstagramReelPublishApplier;
  beforeEach(() => {
    jest.clearAllMocks();
    row = post();
    repository = {
      upsertByReelKey: jest.fn(async (input) => {
        void input;
        return row;
      }),
      update: jest.fn(async ({ patch }) => {
        row = { ...row, ...patch } as InstagramPost;
        return row;
      }),
      findByReelKey: jest.fn(),
      listPublishedSince: jest.fn(),
      setFeatures: jest.fn(),
    };
    graph = {
      isConfigured: jest.fn().mockReturnValue(true),
      getPublishingLimit: jest.fn().mockResolvedValue({ usage: 0, total: 100 }),
      createStoryContainer: jest.fn(),
      createReelContainer: jest
        .fn()
        .mockResolvedValue({ containerId: 'container' }),
      uploadVideo: jest.fn().mockResolvedValue(undefined),
      getContainerStatus: jest.fn().mockResolvedValue({
        statusCode: ContainerStatusCode.FINISHED,
        status: null,
      }),
      publish: jest
        .fn()
        .mockResolvedValue({ mediaId: 'media', configIssue: null }),
      getMedia: jest.fn().mockResolvedValue({
        permalink: 'link',
        timestamp: '2026-11-05T00:00:00Z',
      }),
      listRecentMedia: jest.fn().mockResolvedValue([]),
      debugPageToken: jest.fn(),
      getMediaInsights: jest.fn(),
      getFollowersCount: jest.fn(),
    };
    jest.mocked(readFile).mockResolvedValue(video as never);
    close = jest.fn().mockResolvedValue(undefined);
    videoHost = {
      open: jest.fn().mockResolvedValue({ url: 'https://host/v.mp4', close }),
    };
    applier = new InstagramReelPublishApplier(repository, graph, videoHost);
    applier.pollIntervalMs = 0;
    applier.settleIntervalMs = 0;
    applier.now = () => new Date('2026-11-05T03:00:00Z');
  });
  it('지난 날짜 릴스는 업로드하지 않고 거절한다', async () => {
    applier.now = () => new Date('2026-11-06T00:30:00Z');
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_REEL_STALE',
    });
    expect(videoHost.open).not.toHaveBeenCalled();
    expect(graph.createReelContainer).not.toHaveBeenCalled();
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('처리 중 KST 자정을 넘기면 게시 직전에 거절한다', async () => {
    const times = [
      new Date('2026-11-05T14:58:00Z'),
      new Date('2026-11-05T15:02:00Z'),
    ];
    applier.now = () => times.shift() ?? new Date('2026-11-05T15:02:00Z');
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_REEL_STALE',
    });
    expect(graph.createReelContainer).toHaveBeenCalled();
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('한도 조회 중 KST 자정을 넘기면 게시 시도 기록 없이 거절한다', async () => {
    // 한도 조회는 업로드 전과 게시 전 두 번 한다. 게시 전 조회 중에 자정을 넘긴다.
    let quotaCalls = 0;
    let crossed = false;
    graph.getPublishingLimit.mockImplementation(async () => {
      quotaCalls += 1;
      crossed = quotaCalls >= 2;
      return { usage: 0, total: 100 };
    });
    applier.now = () =>
      crossed
        ? new Date('2026-11-05T15:00:30Z')
        : new Date('2026-11-05T14:59:30Z');
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_REEL_STALE',
    });
    expect(graph.publish).not.toHaveBeenCalled();
    expect(row.publishAttemptedAt).toBeNull();
  });
  it('전날 시도한 게시가 다음 날 게시됨으로 확인되면 결과를 기록한다', async () => {
    row = {
      ...post(),
      containerId: 'old-container',
      containerCreatedAt: new Date('2026-11-05T09:59:00Z'),
      publishAttemptedAt: new Date('2026-11-05T10:00:00Z'),
      status: InstagramPostStatus.PUBLISHING,
    };
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockResolvedValue([
      {
        id: 'media',
        caption: 'caption',
        timestamp: '2026-11-05T10:00:30Z',
        permalink: 'link',
      },
    ] as never);
    applier.now = () => new Date('2026-11-06T00:30:00Z');
    await applier.apply(preview);
    expect(graph.publish).not.toHaveBeenCalled();
    expect(row.status).toBe('PUBLISHED');
  });
  it('전날 실패한 게시를 다음 날 다시 누르면 새 컨테이너로 게시하지 않는다', async () => {
    row = {
      ...post(),
      containerId: 'old-container',
      publishAttemptedAt: new Date('2026-11-05T10:00:00Z'),
      status: InstagramPostStatus.PUBLISHING,
    };
    graph.getContainerStatus
      .mockResolvedValueOnce({
        statusCode: ContainerStatusCode.EXPIRED,
        status: null,
      })
      .mockResolvedValue({
        statusCode: ContainerStatusCode.FINISHED,
        status: null,
      });
    applier.now = () => new Date('2026-11-06T00:30:00Z');
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_REEL_STALE',
    });
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('검증한 영상을 공개 주소로 열어 video_url 로 넘기고 처리가 끝난 뒤 닫는다', async () => {
    graph.getContainerStatus.mockImplementationOnce(async () => {
      expect(close).not.toHaveBeenCalled();
      return { statusCode: ContainerStatusCode.FINISHED, status: null };
    });
    await applier.apply(preview);
    expect(videoHost.open).toHaveBeenCalledWith(video);
    expect(graph.createReelContainer).toHaveBeenCalledWith(
      expect.objectContaining({ videoUrl: 'https://host/v.mp4' }),
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(
      graph.publish.mock.invocationCallOrder[0],
    );
    expect(graph.uploadVideo).not.toHaveBeenCalled();
    expect(row.status).toBe('PUBLISHED');
  });
  it('Meta 가 영상 처리에 실패해도 공개 주소를 닫고 게시하지 않는다', async () => {
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.ERROR,
      status: 'Error: 2207076',
    });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_CONTAINER_FAILED',
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('공개 주소를 열지 못하면 컨테이너를 만들지 않는다', async () => {
    videoHost.open.mockRejectedValue(
      new InstagramException({
        code: InstagramErrorCode.VIDEO_HOST_FAILED,
        message: 'tunnel',
      }),
    );
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_VIDEO_HOST_FAILED',
    });
    expect(graph.createReelContainer).not.toHaveBeenCalled();
  });
  it('게시가 꺼져 있으면 파싱과 선점 전에 중단한다', async () => {
    graph.isConfigured.mockReturnValue(false);
    await expect(
      applier.apply({ ...preview, payload: null }),
    ).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_DISABLED',
      message: '인스타 게시가 꺼져 있습니다(INSTAGRAM_PUBLISH_ENABLED)',
    });
    expect(repository.upsertByReelKey).not.toHaveBeenCalled();
    expect(graph.getPublishingLimit).not.toHaveBeenCalled();
  });
  it('정상 릴스를 게시하고 결과를 기록한다', async () => {
    graph.getContainerStatus.mockResolvedValueOnce({
      statusCode: ContainerStatusCode.IN_PROGRESS,
      status: null,
    });
    const result = await applier.apply(preview);
    expect(result.message).toContain('link');
    expect(row.status).toBe('PUBLISHED');
    expect(
      repository.update.mock.invocationCallOrder.find(
        (_, index) =>
          repository.update.mock.calls[index][0].patch
            .publishAttemptedAt instanceof Date,
      ),
    ).toBeLessThan(graph.publish.mock.invocationCallOrder[0]);
  });
  it('같은 릴스의 다른 카드 두 장을 동시에 승인하면 컨테이너는 하나만 만든다', async () => {
    const results = await Promise.allSettled([
      applier.apply(preview),
      applier.apply({ ...preview, id: 'other' }),
    ]);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(graph.createReelContainer).toHaveBeenCalledTimes(1);
  });
  it('카드의 표지 지점을 컨테이너 생성에 넘긴다', async () => {
    await applier.apply({
      ...preview,
      payload: { ...payload, coverOffsetMs: 9_750 },
    });
    expect(graph.createReelContainer).toHaveBeenCalledWith({
      caption: 'caption',
      videoUrl: 'https://host/v.mp4',
      thumbOffsetMs: 9_750,
    });
  });
  it('게시 시도 기록이 있으면 파일 검사보다 정산을 먼저 한다', async () => {
    row = {
      ...row,
      status: InstagramPostStatus.PUBLISHING,
      containerId: 'container',
      containerCreatedAt: new Date('2026-11-01'),
      publishAttemptedAt: new Date(),
    };
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockResolvedValue([
      {
        id: 'media',
        caption: 'caption',
        permalink: 'link',
        timestamp: '2026-11-05T00:00:00Z',
      },
    ]);
    jest.mocked(readFile).mockRejectedValue(new Error('missing') as never);
    await applier.apply(preview);
    expect(row.status).toBe('PUBLISHED');
    expect(readFile).not.toHaveBeenCalled();
  });
  it('게시 응답을 잃고 상태가 계속 FINISHED 면 재게시하지 않고 확인을 요청한다', async () => {
    graph.publish.mockRejectedValue(new Error('lost'));
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
    expect(graph.publish).toHaveBeenCalledTimes(1);
  });
  it('게시 후 원장 저장에 실패하면 기록 미완료를 알린다', async () => {
    repository.update.mockImplementation(async ({ patch }) => {
      if (patch.mediaId) {
        throw new Error('db failed');
      }
      row = { ...row, ...patch } as InstagramPost;
      return row;
    });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
      message:
        '인스타에는 올라갔지만 기록을 마치지 못했습니다. 잠시 뒤 다시 누르면 올라간 게시물을 찾아 기록합니다',
    });
    expect(graph.listRecentMedia).not.toHaveBeenCalled();
    // 업로드 처리 대기 1회 + 게시 직전 확인 1회. 게시 뒤 정산 조회는 없어야 한다.
    expect(graph.getContainerStatus).toHaveBeenCalledTimes(2);
  });
  it('게시 후 상세 조회에 실패하면 기록 미완료를 알린다', async () => {
    graph.getMedia.mockRejectedValue(new Error('failed'));
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
      message:
        '인스타에는 올라갔지만 기록을 마치지 못했습니다. 잠시 뒤 다시 누르면 올라간 게시물을 찾아 기록합니다',
    });
  });
  it('게시 후 마감 기록에 실패하면 기록 미완료를 알린다', async () => {
    repository.update.mockImplementation(async ({ patch }) => {
      if (patch.status === InstagramPostStatus.PUBLISHED) {
        throw new Error('failed');
      }
      row = { ...row, ...patch } as InstagramPost;
      return row;
    });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
      message:
        '인스타에는 올라갔지만 기록을 마치지 못했습니다. 잠시 뒤 다시 누르면 올라간 게시물을 찾아 기록합니다',
    });
  });
  it('게시가 미확정이면 Graph 오류 상세를 보존한다', async () => {
    graph.publish.mockRejectedValue(
      new InstagramException({
        code: InstagramErrorCode.GRAPH_REQUEST_FAILED,
        message: 'Meta 오류 25/2207050: 제한',
      }),
    );
    await expect(applier.apply(preview)).rejects.toThrow('2207050');
    expect(row.lastError).toContain('2207050');
  });
  it('초 단위 게시 시각이 컨테이너 생성 시각과 같으면 일치한다', async () => {
    row = {
      ...row,
      containerId: 'container',
      containerCreatedAt: new Date('2026-11-05T12:00:00.700Z'),
    };
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockResolvedValue([
      {
        id: 'media',
        caption: 'caption',
        permalink: 'link',
        timestamp: '2026-11-05T12:00:00+0000',
      },
    ]);
    await expect(applier.apply(preview)).resolves.toMatchObject({
      message: expect.stringContaining('link'),
    });
  });
  it('Graph의 콜론 없는 시간대 표기를 날짜로 파싱한다', () => {
    expect(new Date('2026-11-05T12:00:00+0000').toISOString()).toBe(
      '2026-11-05T12:00:00.000Z',
    );
  });
  it('캡션의 줄 끝 공백과 CRLF 차이를 무시하고 대조한다', async () => {
    row = {
      ...row,
      containerId: 'container',
      containerCreatedAt: new Date('2026-11-01'),
    };
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockResolvedValue([
      {
        id: 'media',
        caption: 'cafe\u0301  text  \r\nsecond ',
        permalink: 'link',
        timestamp: '2026-11-05T12:00:00Z',
      },
    ]);
    await expect(
      applier.apply({
        ...preview,
        payload: { ...payload, caption: 'café text\nsecond' },
      }),
    ).resolves.toMatchObject({ message: expect.stringContaining('link') });
  });
  it('같은 캡션 게시물이 두 건이면 자동으로 확정하지 않는다', async () => {
    row = {
      ...row,
      containerId: 'container',
      containerCreatedAt: new Date('2026-11-01'),
      publishAttemptedAt: new Date(),
    };
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockResolvedValue([
      {
        id: '1',
        caption: 'caption',
        permalink: 'link',
        timestamp: '2026-11-05T00:00:00Z',
      },
      {
        id: '2',
        caption: 'caption',
        permalink: 'link2',
        timestamp: '2026-11-05T00:00:00Z',
      },
    ]);
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
  });
  it('이미 게시된 릴스는 기존 링크를 반환한다', async () => {
    row = { ...row, status: InstagramPostStatus.PUBLISHED, permalink: 'old' };
    expect((await applier.apply(preview)).message).toContain('old');
    expect(graph.getPublishingLimit).not.toHaveBeenCalled();
  });
  it('다른 카드가 선점한 릴스는 게시하지 않는다', async () => {
    await expect(
      applier.apply({ ...preview, id: 'other' }),
    ).rejects.toMatchObject({ errorCode: 'INSTAGRAM_REEL_CLAIMED' });
    expect(graph.createReelContainer).not.toHaveBeenCalled();
  });
  it('오류 기록이 실패해도 InstagramException을 던진다', async () => {
    jest.mocked(readFile).mockRejectedValue(new Error('missing') as never);
    repository.update.mockRejectedValue(new Error('db failed'));
    await expect(applier.apply(preview)).rejects.toBeInstanceOf(
      InstagramException,
    );
  });
  it('영상 파일이 없으면 실패한다', async () => {
    jest.mocked(readFile).mockRejectedValue(new Error('missing') as never);
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_VIDEO_MISSING',
    });
    expect(graph.getPublishingLimit).not.toHaveBeenCalled();
  });
  it('영상이 변경되면 실패한다', async () => {
    jest.mocked(readFile).mockResolvedValue(Buffer.from('changed') as never);
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_VIDEO_CHANGED',
    });
    expect(graph.getPublishingLimit).not.toHaveBeenCalled();
  });
  it('게시 한도를 초과하면 실패한다', async () => {
    graph.getPublishingLimit.mockResolvedValue({ usage: 100, total: 100 });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_QUOTA_EXCEEDED',
    });
    expect(graph.createReelContainer).not.toHaveBeenCalled();
  });
  it('업로드된 컨테이너로 게시를 재개한다', async () => {
    row = {
      ...row,
      containerId: 'container',
      containerCreatedAt: new Date(),
      uploadedAt: new Date(),
    };
    await applier.apply(preview);
    expect(graph.createReelContainer).not.toHaveBeenCalled();
    expect(graph.publish).toHaveBeenCalledTimes(1);
  });
  it('처리 대기가 끊긴 컨테이너가 이미 처리 완료면 새로 만들지 않고 게시한다', async () => {
    row = {
      ...row,
      containerId: 'container',
      containerCreatedAt: new Date(),
      uploadedAt: null,
    };
    await applier.apply(preview);
    expect(videoHost.open).not.toHaveBeenCalled();
    expect(graph.createReelContainer).not.toHaveBeenCalled();
    expect(graph.publish).toHaveBeenCalledWith('container');
  });
  it('처리 대기가 끊긴 컨테이너가 아직 처리 중이면 새로 올린다', async () => {
    row = {
      ...row,
      containerId: 'old',
      containerCreatedAt: new Date(),
      uploadedAt: null,
    };
    graph.getContainerStatus.mockResolvedValueOnce({
      statusCode: ContainerStatusCode.IN_PROGRESS,
      status: null,
    });
    await applier.apply(preview);
    expect(graph.createReelContainer).toHaveBeenCalledTimes(1);
    expect(graph.publish).toHaveBeenCalledWith('container');
  });
  it('만료된 컨테이너는 새로 만들어 게시한다', async () => {
    row = { ...row, containerId: 'old', uploadedAt: new Date() };
    graph.getContainerStatus.mockResolvedValueOnce({
      statusCode: ContainerStatusCode.EXPIRED,
      status: null,
    });
    await applier.apply(preview);
    expect(graph.createReelContainer).toHaveBeenCalledTimes(1);
  });
  it('게시 응답을 잃어도 게시 상태면 결과를 정산한다', async () => {
    graph.publish.mockRejectedValue(new Error('lost'));
    const finished = {
      statusCode: ContainerStatusCode.FINISHED,
      status: null,
    };
    graph.getContainerStatus
      .mockResolvedValueOnce(finished)
      .mockResolvedValueOnce(finished)
      .mockResolvedValue({
        statusCode: ContainerStatusCode.PUBLISHED,
        status: null,
      });
    graph.listRecentMedia.mockImplementation(async () => [
      {
        id: 'media',
        caption: 'caption',
        permalink: 'link',
        timestamp: new Date(Date.now() + 1000).toISOString(),
      },
    ]);
    await applier.apply(preview);
    expect(row.status).toBe('PUBLISHED');
    expect(graph.publish).toHaveBeenCalledTimes(1);
  });
  it('게시 결과가 미확정이면 재시도 시 확인을 요청한다', async () => {
    row = {
      ...row,
      status: InstagramPostStatus.PUBLISHING,
      containerId: 'container',
      containerCreatedAt: new Date(Date.now() - 11 * 60_000),
      uploadedAt: new Date(Date.now() - 11 * 60_000),
      publishAttemptedAt: new Date(Date.now() - 11 * 60_000),
    };
    await applier.apply(preview);
    expect(graph.createReelContainer).not.toHaveBeenCalled();
    expect(graph.publish).toHaveBeenCalledTimes(1);
  });
  it('게시 결과가 불확실한 뒤 10분 안에 다시 누르면 재게시하지 않는다', async () => {
    graph.publish.mockRejectedValueOnce(new Error('lost'));
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
    expect(graph.publish).toHaveBeenCalledTimes(1);

    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
    expect(graph.publish).toHaveBeenCalledTimes(1);
    expect(graph.createReelContainer).toHaveBeenCalledTimes(1);
  });
  it('게시 결과가 불확실한 뒤 10분이 지나면 같은 컨테이너로 한 번 재시도한다', async () => {
    graph.publish.mockRejectedValueOnce(new Error('lost'));
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
    row = { ...row, publishAttemptedAt: new Date(Date.now() - 11 * 60_000) };

    await applier.apply(preview);
    expect(graph.publish).toHaveBeenCalledTimes(2);
    expect(graph.publish).toHaveBeenLastCalledWith('container');
    expect(graph.createReelContainer).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('PUBLISHED');
  });
  it('게시 시도에 컨테이너가 없으면 중단한다', async () => {
    row = {
      ...row,
      status: InstagramPostStatus.PUBLISHING,
      containerId: null,
      publishAttemptedAt: new Date(),
    };
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PUBLISH_UNCONFIRMED',
    });
    expect(graph.createReelContainer).not.toHaveBeenCalled();
  });
  it('게시 시도 뒤에는 업로드 시각이 없어도 컨테이너를 교체하지 않는다', async () => {
    row = {
      ...row,
      status: InstagramPostStatus.PUBLISHING,
      containerId: 'container',
      containerCreatedAt: new Date(Date.now() - 11 * 60_000),
      uploadedAt: null,
      publishAttemptedAt: new Date(Date.now() - 11 * 60_000),
    };
    await applier.apply(preview);
    expect(graph.createReelContainer).not.toHaveBeenCalled();
    expect(graph.publish).toHaveBeenCalledWith('container');
  });
  it('폴링 중 게시가 확인되면 재게시 없이 정산한다', async () => {
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.PUBLISHED,
      status: null,
    });
    graph.listRecentMedia.mockImplementation(async () => [
      {
        id: 'media',
        caption: 'caption',
        permalink: 'link',
        timestamp: new Date(Date.now() + 1000).toISOString(),
      },
    ]);
    await applier.apply(preview);
    expect(row.status).toBe('PUBLISHED');
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('영상 처리 시간이 초과되면 공개 주소를 닫고 실패한다', async () => {
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.IN_PROGRESS,
      status: null,
    });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_PROCESSING_TIMEOUT',
    });
    expect(graph.getContainerStatus).toHaveBeenCalledTimes(5);
    expect(row.containerId).toBe('container');
    expect(close).toHaveBeenCalledTimes(1);
    expect(graph.publish).not.toHaveBeenCalled();
  });
  it('컨테이너 오류가 발생하면 실패한다', async () => {
    graph.getContainerStatus.mockResolvedValue({
      statusCode: ContainerStatusCode.ERROR,
      status: 'subcode 42',
    });
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_CONTAINER_FAILED',
    });
    expect(row.lastError).toContain('subcode 42');
  });
  it('토큰 오류를 그대로 전달한다', async () => {
    graph.publish.mockRejectedValue(
      new InstagramException({
        code: InstagramErrorCode.TOKEN_INVALID,
        message: 'invalid',
      }),
    );
    await expect(applier.apply(preview)).rejects.toMatchObject({
      errorCode: 'INSTAGRAM_TOKEN_INVALID',
    });
    expect(row.lastError).toContain('INSTAGRAM_TOKEN_INVALID');
  });
  it('설정 문제가 있으면 결과에 주의를 표시한다', async () => {
    graph.publish.mockResolvedValue({
      mediaId: 'media',
      configIssue: 'warning',
    });
    expect((await applier.apply(preview)).message).toContain('주의: warning');
  });
});

describe('isSamePost', () => {
  it('캡션과 기준 시각이 일치하면 같은 게시물로 판정한다', () => {
    const item = {
      id: 'id',
      permalink: 'link',
      caption: '한글\r\n문장 ',
      timestamp: '2026-11-05T00:00:00Z',
    };
    expect(
      isSamePost({
        item,
        caption: '한글\n문장',
        notBeforeMs: Date.parse(item.timestamp),
      }),
    ).toBe(true);
  });
  it('게시 시각이 기준보다 빠르면 다른 게시물로 판정한다', () => {
    const item = {
      id: 'id',
      permalink: 'link',
      caption: 'caption',
      timestamp: '2026-11-05T00:00:00Z',
    };
    expect(
      isSamePost({
        item,
        caption: 'caption',
        notBeforeMs: Date.parse(item.timestamp) + 1,
      }),
    ).toBe(false);
  });
});
