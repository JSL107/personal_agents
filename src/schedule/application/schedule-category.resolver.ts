import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ScheduleItemRecord } from '../domain/schedule.type';
import { resolveScheduleCategory } from '../domain/schedule-category';

@Injectable()
export class ScheduleCategoryResolver {
  constructor(private readonly configService: ConfigService) {}

  withCategory(item: ScheduleItemRecord): ScheduleItemRecord {
    const rawOwners =
      this.configService.get<string>('SCHEDULE_WORK_GITHUB_OWNERS') ?? '';
    const workGithubOwners = rawOwners
      .split(',')
      .map((owner) => owner.trim())
      .filter(Boolean);
    const category = resolveScheduleCategory({ ...item, workGithubOwners });
    return { ...item, category };
  }

  withCategories(items: ScheduleItemRecord[]): ScheduleItemRecord[] {
    const resolved = items.map((item) => this.withCategory(item));
    return resolved;
  }
}
