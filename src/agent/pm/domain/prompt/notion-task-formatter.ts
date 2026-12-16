import { wrapUntrustedInput } from '../../../../common/llm/untrusted-input.util';
import { NotionTask } from '../../../../notion/domain/notion.type';
import {
  filterMyNotionTask,
  isAssignedToMe,
  readNotionStatus,
} from '../../../../schedule/domain/notion-task-filter';
import { NotionTaskFilterConfig } from '../../../../schedule/domain/notion-task-filter.type';
import { comparePlainDate } from '../../../vacation/domain/plain-date';

export const MAX_NOTION_ITEMS = 30;

export interface NotionFormatResult {
  content: string;
  truncatedCount: number;
  selectedPageIds: string[];
}

export interface NotionFormatOptions {
  maxItems?: number;
  selectionConfig?: NotionTaskFilterConfig;
}

interface FormatNotionTasksInput {
  tasks: NotionTask[];
  options?: NotionFormatOptions;
}

// Notion task DB 의 row 들을 PM prompt section 으로 변환.
// 속성 schema 는 DB 마다 달라서 generic 표기 — title 강조 + 모든 non-empty property 를 콤마 구분으로.
// DB 간 섞인 항목은 최근 수정순으로 재정렬한 뒤 maxItems 까지 표기한다.
export const formatNotionTasksAsPromptSection = ({
  tasks,
  options = {},
}: FormatNotionTasksInput): NotionFormatResult => {
  const maxItems = options.maxItems ?? MAX_NOTION_ITEMS;
  // 라벨·생략 안내는 경계 밖, 페이지에서 읽어온 값만 경계 안 (github-task-formatter 와 같은 규칙).
  const header = '[Notion task DB 의 항목]';
  const lines: string[] = [];

  // 대상 DB 조회가 전부 실패하면 client 가 예외로 끊으므로 (권한 미부여 / not_found) 여기 0건은
  // "조회는 됐는데 컷오프 안에 항목이 없다" 는 뜻이다. DB 가 2개 이상이고 일부만 실패한 경우는
  // 여전히 skip + warn 이라 이 문구로 합류할 수 있다 — 그 구분은 로그가 들고 있다.
  if (tasks.length === 0) {
    return {
      content: [header, '(없음 — 컷오프 기간 내 편집된 항목이 없음)'].join(
        '\n',
      ),
      truncatedCount: 0,
      selectedPageIds: [],
    };
  }

  // 업무 수집기가 쓰는 동일한 담당자·상태·마감 설정으로 선정한다. 상태가 없는 DB는
  // 미완료로 간주하고, 담당자 값이 없는 업무도 후보로 남겨 정보 손실을 피한다.
  const config = options.selectionConfig;
  const candidates = tasks.filter((task) => {
    if (!config) {
      return true;
    }
    const status = readNotionStatus(task.properties, config);
    return status === 'ACTIVE';
  });
  if (candidates.length === 0) {
    const content = [header, '(진행 중인 항목 없음)'].join('\n');
    return {
      content,
      truncatedCount: tasks.length,
      selectedPageIds: [],
    };
  }
  const visible = [...candidates]
    .sort((left, right) => compareNotionTasks({ left, right, config }))
    .slice(0, maxItems);
  const truncatedCount = tasks.length - visible.length;

  for (const task of visible) {
    const propsLine = formatPropertiesInline(task.properties);
    const propsTail = propsLine ? ` — ${propsLine}` : '';
    lines.push(`- "${task.title}"${propsTail}`);
  }

  // title 과 property 값은 그 DB 에 쓰기 권한이 있는 누구나 정할 수 있다 — 공유 DB 면
  // 내가 쓰지 않은 문자열이 그대로 들어온다. 항목 전체를 감싼다.
  const tail =
    truncatedCount > 0
      ? [
          `(+${truncatedCount}건 생략 — 총 ${tasks.length}건 중 ${visible.length}건만 표기)`,
        ]
      : [];

  const selectedPageIds = visible.map((task) => task.pageId);
  const content = [header, wrapUntrustedInput(lines.join('\n')), ...tail].join(
    '\n',
  );
  return {
    content,
    truncatedCount,
    selectedPageIds,
  };
};

const compareNotionTasks = ({
  left,
  right,
  config,
}: {
  left: NotionTask;
  right: NotionTask;
  config?: NotionTaskFilterConfig;
}): number => {
  if (config) {
    const leftAssigned = isAssignedToMe({
      properties: left.properties,
      config,
    });
    const rightAssigned = isAssignedToMe({
      properties: right.properties,
      config,
    });
    if (leftAssigned !== rightAssigned) {
      if (leftAssigned) {
        return -1;
      }
      return 1;
    }
    const leftDue = filterMyNotionTask(left, config)?.dueDate;
    const rightDue = filterMyNotionTask(right, config)?.dueDate;
    if (leftDue && rightDue) {
      const dueOrder = comparePlainDate(leftDue, rightDue);
      if (dueOrder !== 0) {
        return dueOrder;
      }
    } else if (leftDue || rightDue) {
      if (leftDue) {
        return -1;
      }
      return 1;
    }
  }
  return (right.lastEditedTime ?? '').localeCompare(left.lastEditedTime ?? '');
};

const formatPropertiesInline = (properties: Record<string, string>): string => {
  const entries = Object.entries(properties).filter(
    ([, value]) => value && value.length > 0,
  );
  if (entries.length === 0) {
    return '';
  }
  return entries.map(([key, value]) => `${key}: ${value}`).join(', ');
};
