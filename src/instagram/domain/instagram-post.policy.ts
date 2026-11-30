import { InstagramException } from './instagram.exception';
import { InstagramErrorCode } from './instagram-error-code.enum';
import { InstagramPost, InstagramPostStatus } from './instagram-post.type';
import { ContainerStatusCode } from './port/meta-graph.port';

export const assertClaimable = ({
  post,
  previewActionId,
}: {
  post: InstagramPost;
  previewActionId: string;
}): void => {
  // 이미 게시된 릴스는 어느 카드가 눌러도 결과만 돌려주면 되므로 막지 않는다.
  const ownedByAnotherCard = post.previewActionId !== previewActionId;
  const alreadyPublished = post.status === InstagramPostStatus.PUBLISHED;
  if (ownedByAnotherCard && !alreadyPublished) {
    throw new InstagramException({
      code: InstagramErrorCode.REEL_CLAIMED,
      message: '같은 릴스의 다른 카드가 맡고 있습니다',
    });
  }
};

// 지난 날짜 릴스는 게시하지 않는다. 밀린 전날 카드를 아침에 누르면 그날 릴스와 몇 분 간격으로 연달아
// 올라가 뒤의 것의 도달이 106 → 38 로 깎였다(2026-11-23, 11-30 같은 패턴).
// 실제 게시(graph.publish) 직전에 부른다. 재게시·새 컨테이너·자정을 넘긴 처리가 모두 그곳을 지난다.
export const assertReelOfToday = ({
  reelKey,
  today,
}: {
  reelKey: string;
  today: string;
}): void => {
  const reelDay = reelKey.slice(0, 10);
  if (reelDay < today) {
    throw new InstagramException({
      code: InstagramErrorCode.REEL_STALE,
      message: `${reelDay} 릴스는 지난 날짜라 올리지 않습니다(오늘 릴스와 연달아 올라가 도달이 깎입니다)`,
    });
  }
};

// 시작 전 검사: 새로 시작하는 지난 날짜 릴스는 업로드도 하지 않는다. 이미 게시를 시도한 행은 결과 확인을
// 막으면 안 되므로 통과시킨다(그 행이 다시 게시로 가면 assertReelOfToday 가 막는다).
export const assertNotStale = ({
  post,
  today,
}: {
  post: InstagramPost;
  today: string;
}): void => {
  const started =
    post.status === InstagramPostStatus.PUBLISHED ||
    post.publishAttemptedAt !== null ||
    post.mediaId !== null;
  if (!started) {
    assertReelOfToday({ reelKey: post.reelKey, today });
  }
};

// Meta 문서상 ERROR 는 처리 실패, EXPIRED 는 "24시간 안에 게시되지 않음" 이다. 둘 다 게시되지 않은 채
// 끝난 컨테이너라, 새 컨테이너로 다시 시작해도 공개 계정에 두 번 올라가지 않는다.
export const isClosedWithoutPublish = (
  statusCode: ContainerStatusCode,
): boolean =>
  statusCode === ContainerStatusCode.ERROR ||
  statusCode === ContainerStatusCode.EXPIRED;
