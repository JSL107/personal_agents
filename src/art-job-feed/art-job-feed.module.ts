import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import {
  ART_JOB_SOURCES_PORT,
  ArtJobSourcePort,
  GAME_IMAGE_RESOLVER_PORT,
  IMAGE_DOWNLOADER_PORT,
} from './domain/port/art-job-feed.ports';
import { ART_JOB_KEYWORD_REPOSITORY_PORT } from './domain/port/art-job-keyword.repository.port';
import { ART_JOB_POSTING_REPOSITORY_PORT } from './domain/port/art-job-posting.repository.port';
import { ArtJobKeywordPrismaRepository } from './infrastructure/art-job-keyword.prisma.repository';
import { ArtJobPostingPrismaRepository } from './infrastructure/art-job-posting.prisma.repository';
import { GameImageResolver } from './infrastructure/game-image.resolver';
import { GamejobSource } from './infrastructure/gamejob.source';
import { GreetingSource } from './infrastructure/greeting.source';
import { ImageDownloader } from './infrastructure/image.downloader';
import { JobkoreaSource } from './infrastructure/jobkorea.source';
import { KakaoImageSearch } from './infrastructure/kakao-image.search';

@Module({
  imports: [PrismaModule],
  providers: [
    KakaoImageSearch,
    GamejobSource,
    JobkoreaSource,
    GreetingSource,
    // 순서 = 게시 순서의 기준(회차 상한 안에서 번갈아 채움). 같은 공고가 겹치면 앞 출처 것을 보낸다.
    {
      provide: ART_JOB_SOURCES_PORT,
      useFactory: (...sources: ArtJobSourcePort[]): ArtJobSourcePort[] =>
        sources,
      inject: [GamejobSource, JobkoreaSource, GreetingSource],
    },
    { provide: GAME_IMAGE_RESOLVER_PORT, useClass: GameImageResolver },
    { provide: IMAGE_DOWNLOADER_PORT, useClass: ImageDownloader },
    {
      provide: ART_JOB_POSTING_REPOSITORY_PORT,
      useClass: ArtJobPostingPrismaRepository,
    },
    {
      provide: ART_JOB_KEYWORD_REPOSITORY_PORT,
      useClass: ArtJobKeywordPrismaRepository,
    },
  ],
  exports: [
    ART_JOB_SOURCES_PORT,
    GAME_IMAGE_RESOLVER_PORT,
    IMAGE_DOWNLOADER_PORT,
    ART_JOB_POSTING_REPOSITORY_PORT,
    ART_JOB_KEYWORD_REPOSITORY_PORT,
  ],
})
export class ArtJobFeedModule {}
