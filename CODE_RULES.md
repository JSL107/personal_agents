# CODE RULES

이 문서는 `personal_agents` 프로젝트의 코드 작성 기준이다.
목표는 "가독성", "책임 분리", "일관성"을 최우선으로 유지하는 것이다.

---

## 1) 핵심 원칙 (MUST)

1. `return` 문에는 복잡한 연산(삼항 중첩, 메서드 체이닝 2단계 이상, 복합 조건식)을 넣지 않는다. 단순 참조나 단일 표현식은 허용한다.
   - 중첩이 없는 삼항이라도 **갈래 안에 함수·메서드 호출이나 템플릿 조립이 들어가면** return 밖으로 뺀다. 비교·분기·호출·조립이 한 줄에 몰리면 단일 표현식이 아니다. 빈 경우를 먼저 돌려보내거나(early return) 값을 `const` 로 받은 뒤 return 한다.
     - ❌ `` return fields.length > 0 ? ` (${fields.join(', ')})` : ''; ``
     - ✅ `if (fields.length === 0) { return ''; }` → `const detail = fields.join(', ');` → `` return ` (${detail})`; ``
   - return 은 값을 돌려주는 자리다. 분기(삼항)·조건 결합(`&&`·`||`)·계산은 갈래가 값 참조뿐이어도 return 전에 if·early return 이나 이름 붙인 `const` 로 한다 — 콜백 안의 return 도 같다(#1094·#1097 리뷰). `check:style` 의 `return-expression` 이 추가된 줄에서 막는다.
     - ❌ `return isCompanyTag ? '' : tag;` → ✅ `if (isCompanyTag) { return ''; }` → `return tag;`
     - ❌ `return id !== undefined && id !== '' && text.startsWith(id);` → ✅ `if (!id) { return false; }` → `return text.startsWith(id);`
     - 예외: `reduce` 콜백의 누산 계산(`return count + 1`)과 `??` 기본값(`return found ?? null`)은 허용한다 — 누산값이 이미 이름이고, `??` 는 판정이 아니라 값 채우기다.
     - 화살표 함수의 짧은 본문(`(value) => value === null ? '-' : String(value)`)도 암묵적 return 이라 같은 모양이다. `check:style` 의 `arrow-body-ternary` 가 경고한다(`instanceof` 로 타입을 좁히는 삼항은 `ternary-call-branch` 와 같은 기준으로 제외 — `error instanceof Error ? error.message : String(error)` 등). 비교 하나만 돌려주는 술어(`return a === b`)는 단일 표현식이라 허용한다.
   - 삼항 안에 삼항을 넣지 않는다 — return 밖(변수·인자·템플릿 안)에서도 같다. if·early return 이나 `ts-pattern` 의 `match` 로 푼다(`check:style` 의 `nested-ternary` 가 추가된 줄에서 막는다).
   - 이 기준 이전에 쓴 코드에 같은 모양이 남아 있다(2026-11-06 기준 약 17곳). 일부러 찾아 고치지 않고, 그 함수를 손댈 때 함께 고친다.
2. 기본은 `const` 기반 화살표 함수를 사용한다.
3. 단, `function` 선언이 더 읽기 쉽거나(재귀, 호이스팅, 명확한 의도 표현) 구조상 유리하면 `function`을 사용한다.
4. `if` 분기가 복잡해지면 `ts-pattern`의 `match`를 우선 검토한다. 기준은 분기의 **모양**이다 — 갈래 수나 줄 수가 아니다.
   - **쓴다**: 여러 값의 조합에서 결과 하나를 고르는 판정표 모양(`match({ action, atTarget, movedByHuman })`), 유니온 타입을 빠짐없이 다뤄야 하는 분기(`.exhaustive()` 로 경우가 늘면 컴파일러가 잡는다), 패턴이 타입을 좁혀 non-null 단언(`!`)을 없애는 경우(`P.string`).
   - **쓰지 않는다**: 조건을 차례로 걸러내는 가드 체인(`.when(fn)` 을 잇는 것은 if 사슬에 람다만 더한 꼴이다 — early return 이 낫다), 갈래마다 상태를 고치는 부수효과 분기(`match` 는 값을 돌려주는 식이다 — 결과 값을 먼저 받고 적용은 따로 한다), 두 갈래 분기.
   - 효율은 판단 기준이 아니다. `match` 는 호출마다 패턴 객체·콜백을 만들어 if 보다 조금 비싸지만, 수만 번 도는 반복 안쪽이 아니면 측정되지 않는다. 그런 반복 안쪽에서는 if 를 쓴다.
   - `match(...)` 체인을 `return` 에 바로 쓰지 않는다(1번 규칙). `const decision = match(...)...; return decision;`
   - 예: `decideSortOrder`(`src/agent/career-mate/domain/portfolio-sync-plan.ts`, 판정표), `resolveCliMode`(`scripts/publish-portfolio.ts`, 타입 좁히기) / 쓰지 않은 예: `highlightRejectionReason`(`portfolio-cover.validate.ts`, 가드 체인)
5. 함수/모듈은 고수준 로직에서 저수준 구현 순서로 작성한다(Top-Down).
6. DDD + Layered Architecture를 사용하고 계층 간 책임을 명확히 분리한다.
7. 계층 의존 방향은 항상 바깥(Interface) -> 안쪽(Domain)으로만 향한다.
8. 외부 API는 하나의 독립된 도메인으로 취급하고, DDD Layered Architecture 규칙을 동일하게 적용한다.
9. `enum`은 도메인 용어를 최우선으로 하고, 영어가 오히려 의미 전달을 해치면 한국어를 허용한다.
   - `enum` 과 `Record` 는 키가 어디서 정해지는지로 가른다. 키 집합이 고정이고 코드가 그 값으로 분기하면 `enum` 이다 — 리터럴 나열 타입(`'A' | 'B'`)·`as const` 객체 대신 쓴다. 외부에서 들어오는 문자열(저장소명 등)을 표시 이름으로 바꾸는 표는 `Record<string, string>` 이다 — 키가 코드 밖에서 늘어나므로 enum 으로 묶으면 값이 생길 때마다 코드를 고쳐야 하고, 표에 없는 값은 원문으로 보여 주면 된다.
   - enum 값마다 붙는 표(`Record<AgentType, ...>`)는 둘을 함께 쓴 경우다. 값이 늘면 컴파일러가 빠진 칸을 잡는다.
10. 불필요한 주석은 작성하지 않는다. 필요한 설명, 미해결 이슈, 의사결정 배경만 주석으로 남긴다.
11. 공통 Response 형태를 유지한다.
12. 기존 컨벤션(네이밍, 포맷, 린트, 폴더 구조)을 우선 준수한다.
13. API/서버 코드는 NestJS의 관용적 방식(Nest스럽게)과 RESTful 설계를 지향한다.

---

## 2) 아키텍처/레이어 규칙 (MUST)

1. Domain Layer는 프레임워크/외부 라이브러리에 의존하지 않는다.
   - 예외: 어댑터 등록만을 계약으로 갖는 port 는 등록 대상 프레임워크의 타입을 시그니처에 노출할 수 있다.
     현재 해당하는 곳은 `src/slack/domain/port/slack-handler.port.ts` 하나이며, Bolt `App` 을 감싸는 자체 추상을 두면
     래퍼만 늘고 얻는 게 없어 의도적으로 허용한다. 새로 예외를 만들 때는 이 목록에 파일과 이유를 함께 적는다.
   - I/O·프레임워크 런타임이 없는 순수 계산 라이브러리(`ts-pattern` 등)는 이 규칙의 대상이 아니다.
     막으려는 것은 domain 이 HTTP·DB·큐 같은 실행 환경을 알게 되는 것이지, 분기 표현 도구가 아니다.
2. Application Layer는 유스케이스를 조합하며 트랜잭션 경계를 가진다.
   트랜잭션의 시작/커밋/롤백은 Application Layer에서 선언하고, 실제 구현은 Infrastructure Layer(Unit of Work 등)에 위임한다.
3. Infrastructure Layer는 DB, 외부 API, 메시징 등 구현 세부사항을 담당한다.
4. Controller(Interface Layer)에는 비즈니스 로직을 넣지 않는다.
5. Repository는 영속성 책임만 가지며, 도메인 정책 판단을 하지 않는다.
6. Repository는 서로 참조하지 않는다. 복합 도메인 간 협력이 필요한 경우 Aggregate를 통해 처리한다.
7. 큐(Queue) 처리가 필요한 경우 메시지를 발행하는 Provider와 메시지를 처리하는 Consumer를 명확히 분리한다. 각각 별도 클래스/모듈로 구성하고, Consumer는 Infrastructure Layer에 위치한다.

---

## 3) TypeScript/NestJS 규칙 (SHOULD)

1. `any` 사용은 금지에 가깝게 관리하고, 불가피할 때만 범위를 최소화한다.
   - `as any`·`as never` 로 타입 검사를 끄지 않는다(`check:style` 의 `type-assertion-escape` 가 막는다). 그 밖의 단언(`as T`·`as unknown as T`)은 경고만 한다 — 외부 입력 파싱·Prisma JSON 필드처럼 정당한 쓰임이 있다.
2. DTO/Request 입력 검증은 명시적으로 수행한다(형식, 범위, 필수값).
3. 예외는 도메인/애플리케이션 의미를 담은 커스텀 예외로 던지고, 응답 변환은 전역 레벨에서 일괄 처리한다.
4. `Promise` 반환 함수는 `async/await` 스타일을 일관되게 유지한다.
5. 의존성 생성은 DI 컨테이너를 사용하고 `new` 직접 생성은 최소화한다.
6. Import 순서는 자동 정렬 규칙(`simple-import-sort`)을 따른다.
7. 반환 타입은 인라인 객체(`{ data: string }`) 대신 `type`/`interface`로 명시해 재사용 가능하게 관리한다.
8. 운영 코드에서 `Pick`/`Omit` 은 쓰지 않는다(ESLint `no-restricted-syntax` 로 강제, `*.spec.ts` 제외). 그 밖의 중첩 유틸리티 타입 조합도 지양한다.
   - 함수 인자를 필요한 필드로 좁힐 때는 그 필드를 명시 타입으로 직접 적는다. 원본과 어긋나면 호출부에서 컴파일 에러가 난다.
   - "A 에서 일부를 뺀 타입" 이 필요하면 방향을 뒤집는다. 작은 타입을 먼저 정의하고 큰 타입이 `extends` 한다. `&` 교차 타입으로 확장하지 않는다.
     필드를 손으로 복사하면 원본에 필드가 추가될 때 조용히 어긋나기 때문이다.
   - Prisma·Octokit 처럼 고칠 수 없는 외부 타입은 필요한 필드만 명시 타입으로 적고, 어떤 타입을 본뜬 것인지 주석으로 남긴다.
   - 테스트(`*.spec.ts`)에서는 허용한다. `jest.Mocked<Pick<Usecase, 'execute'>>` 처럼 mock 이 흉내 낼 메서드를 고르는 용도로,
     원본 시그니처가 바뀌면 테스트가 컴파일 에러로 실패해 mock 이 실제 코드와 어긋나는 것(거짓 통과)을 막는다.
9. `if` 문은 단일 라인이더라도 항상 중괄호(`{}`)를 사용한다. (❌ `if (x) return;` → ✅ `if (x) { return; }`)
10. `try-catch` 블록 밖에서는 `return await`를 생략한다. `try-catch` 블록 안에서는 rejection이 catch에서 잡히도록 반드시 `return await`를 사용한다.

    ```ts
    // ❌ try-catch 안에서 await 생략 — rejection이 catch에서 잡히지 않음
    async function bad() {
      try {
        return someAsyncFn();
      } catch (e) { ... }
    }

    // ✅ try-catch 안에서 return await 사용
    async function good() {
      try {
        return await someAsyncFn();
      } catch (e) { ... }
    }
    ```

11. 인자가 둘 이상인 함수 파라미터는 **객체 구조 분해 할당(`{}`) 방식으로 받는다(MUST)**. 이 절의 다른 항목과 달리 리뷰에서 반복 지적되는 필수 규칙이다.

    단, `ExceptionFilter.catch(exception, host)`·`NestInterceptor.intercept(context, next)` 처럼 프레임워크 인터페이스가 인자 순서(Positional Arguments)를 강제하는 경우와 `map`·`sort` 등에 넘기는 콜백은 예외로 한다.

> **PR 전 스타일 검사**: `pnpm check:style`(`pnpm verify` 에 포함)이 이번 브랜치에서 추가된 줄만 대상으로 §1-1·§1-9·§3-1·§3-7·§3-8·§3-11 의 모양을 찾는다. 오류 등급은 실패, 경고 등급은 출력만 한다. 규칙 목록은 `scripts/check-style-diff.cjs` 의 `STYLE_RULES` 가 정본이다.

12. 함수/메서드가 값을 반환한다면 원칙적으로 반환 타입을 명시해 인터페이스(계약)를 명확히 한다.
    - **명시 대상**: `Promise<AgentRunOutcome<T>>`, `Promise<ApiResponse<T>>`, `Promise<DTO>` 등 **사용자 정의 복합 타입(Custom Type)** 반환.
    - **생략 허용**: `void`/`Promise<void>`, `boolean`/`number`/`string` 등 **원시 타입(Primitive Type)** 반환.
    - **생략 허용**: `Promise<PreviewAction>`, `Promise<PreviewAction | null>`처럼 도메인 **엔티티(Entity)**를 그대로 반환하는 Repository/Service 메서드(추론이 자명한 경우).
    - **생략 허용**: `Controller` (Interface Layer) 엔드포인트 라우터 핸들러 메서드(추론이 자명하고, 응답 형태는 전역 `ResponseInterceptor` 가 감싼다).

13. NestJS 기본값과 동일한 `@HttpCode()` 데코레이터는 중복 선언하지 않는다.
    - 기본 상태 코드는 메서드 단위로만 정해진다. `@Post()` 는 201, `@Get()/@Put()/@Delete()/@Patch()` 등 그 외는 200 이다.
    - 핸들러가 `void`/`undefined` 를 반환하더라도 NestJS 가 자동으로 204 로 바꾸지 않는다. 본문 없이 204 가 필요하면 반드시 `@HttpCode(HttpStatus.NO_CONTENT)` 를 명시한다.
    - 기본값과 다른 상태 코드를 의도적으로 쓸 때만 `@HttpCode()` 를 붙인다. (예: `POST` 인데 200 으로 응답하는 검색/검증 API, `DELETE` 후 204 명시)
    - 의미 변화 없는 데코레이터 중복은 코드 리뷰에서 제거 대상이다.

14. DB 접근은 Prisma 를 기본으로 한다. TypeORM 데코레이터/Repository 패턴을 새로 도입하지 않는다.

    ```ts
    // ✅ PrismaService 를 주입받아 DB 접근을 인프라 어댑터 안에 격리
    @Injectable()
    export class AgentRunPrismaRepository implements AgentRunRepositoryPort {
      constructor(private readonly prisma: PrismaService) {}
    }

    // ❌ 새 TypeORM 엔티티/데코레이터 도입 금지
    @Entity()
    export class AgentRunEntity {}
    ```

15. `unknown` 은 **신뢰 경계에서만** 쓰고, 경계에서 한 번에 좁힌 뒤 안쪽에는 명시 타입만 넘긴다(#1102 owner 질문, #1104 후속).
    - 신뢰 경계: `catch` 의 오류 객체, `JSON.parse` 결과, 모델(LLM) 출력, 외부 API 응답·Slack 이벤트 본문·큐(BullMQ) payload, Prisma JSON 컬럼을 읽은 직후.
    - `unknown` 을 인자로 받는 함수는 그 값을 검증·변환하는 함수(`parseXxx`·`isXxx`·`readXxx`·`toXxx` 등)뿐이다. 이미 타입을 아는 값을 `unknown` 으로 받거나 넘기지 않는다.
    - 모양을 모르는 객체는 `as Record<string, unknown>` 으로 단언하지 않고 `isRecord`(`src/common/util/type-guard.util.ts`)로 좁힌다.
    - ❌ 모델 출력을 `RawKptOutput { keep?: unknown }` 으로 한 번 받고, 칸 검증 함수에서 다시 `as Record<string, unknown>` 으로 단언해 칸마다 `typeof` 로 읽는다(`evening-kpt.prompt.ts`, #1102). → ✅ 경계 함수 하나가 `isRecord` 로 좁히고 칸을 검증해 명시 타입을 돌려준다. 안쪽 함수는 그 타입만 받는다.
    - 기계 검사는 두지 않는다. 「`unknown` 인자 + 검증 동사가 아닌 이름」으로 재 보니 최근 머지 48건에서 2건뿐이었고 둘 다 이름만 명사형인 변환 함수였으며, 발단인 #1102 는 잡지 못했다(2026-12-09). 리뷰에서 본다.

---

## 4) 네이밍/파일 구조 규칙 (MUST)

### 네이밍 컨벤션

| 대상                        | 규칙                                    | 예시                                               |
| --------------------------- | --------------------------------------- | -------------------------------------------------- |
| 클래스/인터페이스/타입/Enum | PascalCase                              | `AgentRunService`, `AgentRunStatus`                |
| 변수/함수/메서드            | camelCase                               | `findLatestSucceededRun`, `isActive`               |
| 상수 (모듈 스코프)          | UPPER_SNAKE_CASE                        | `MAX_RETRY_COUNT`                                  |
| 파일명                      | kebab-case                              | `agent-run.prisma.repository.ts`                   |
| NestJS 파일                 | `{name}.{role}.ts`                      | `agent-run.service.ts`, `crawler.controller.ts`    |
| 테스트 파일                 | `{name}.spec.ts` / `{name}.e2e-spec.ts` | `agent-run.service.spec.ts`, `console.e2e-spec.ts` |

#### Repository / Port 네이밍 규칙

- **Domain Port**: 도메인 책임과 계약을 드러내는 이름을 사용한다.
  - **파일명**: `src/{domain}/domain/port/{name}.port.ts`
  - **토큰명**: `{DOMAIN}_{NAME}_PORT` 형태의 `Symbol`
  - **인터페이스명**: `{Name}Port` 또는 `{Domain}RepositoryPort`
- **Prisma 구현체 (인프라)**: 구현 기술과 도메인 이름을 함께 드러낸다.
  - **파일명**: `{domain}.prisma.repository.ts`
  - **클래스명**: `{Domain}PrismaRepository`

#### Repository 계층별 역할 규칙

- **Prisma Repository (인프라)**: 실제 DB 접근만 담당한다.
  - 비즈니스 정책 판단은 Application/Domain 계층에 둔다.
  - 파라미터는 구조분해 할당으로 받아 Prisma query shape 가 바깥 계층에 새지 않게 한다.
  - `where` 조건 조합과 raw SQL 은 repository 내부에 격리한다.
  ```ts
  // ✅
  async findLatestSucceededRun({
    agentType,
    slackUserId,
  }: {
    agentType: AgentType;
    slackUserId?: string;
  }): Promise<SucceededAgentRunSnapshot | null> {
    const where: Prisma.AgentRunWhereInput = {
      agentType,
      status: AgentRunStatus.SUCCEEDED,
    };
    if (slackUserId) {
      where.inputSnapshot = {
        path: ['slackUserId'],
        equals: slackUserId,
      };
    }
    const row = await this.prisma.agentRun.findFirst({
      where,
      select: { id: true, output: true, endedAt: true },
      orderBy: { endedAt: 'desc' },
    });
    if (!row || !row.endedAt) {
      return null;
    }
    return {
      id: row.id,
      output: row.output as unknown,
      endedAt: row.endedAt,
    };
  }
  ```
- **Application Usecase**: repository 를 조합하고 트랜잭션/실행 흐름을 책임진다. Prisma client 를 직접 주입받지 않는다.

### 변수 네이밍 주의사항

1. 변수명에 진행형(-ing)을 사용하지 않는다. 조회된 엔티티/값은 명사형을 사용한다. (❌ `existing` → ✅ `found`, `record`, `target`)
2. 변수명에 줄임말을 사용하지 않는다. (❌ `repo`, `req`, `res`, `err` → ✅ `repository`, `request`, `response`, `error`)
3. 도메인 용어의 경우 영문 풀네임이 오히려 의미 전달을 해친다면 한글 명칭을 사용하는 것도 고려한다.

### 폴더 구조

```
src/
  {domain}/               # 도메인 단위로 분리 (외부 API도 독립 도메인으로 동일하게 취급)
    domain/               # Entity, Value Object, Repository Interface, Domain Service, Aggregate
    application/          # UseCase, Command, Query, DTO
    infrastructure/       # Repository 구현체, Queue Consumer
    interface/            # Controller, DTO(Request/Response), Slack handler, Queue Provider
    {domain}.module.ts
  common/                 # 공통 응답, 필터, 인터셉터, 데코레이터, 유틸
  config/                 # 환경 설정
```

### Prisma Schema 사용 기준

- 새 영속 모델은 `prisma/schema.prisma` 에 추가하고 `pnpm db:push` 로 로컬 스키마를 동기화한다.
- 마이그레이션 파일은 생성하지 않는다. 이 repo 의 현재 운영 규칙은 `prisma db push` 기반 synchronize 이다.
- pgvector 처럼 Prisma 가 직접 지원하지 않는 타입은 `Unsupported(...)` 로 선언하고, 접근은 repository 의 `$queryRaw` / `$executeRaw` 내부에 격리한다.
- public API / Slack surface / webhook payload 와 DB schema 변경은 함께 검토한다. 특히 AgentRun, PreviewAction, careerLog, preference profile 계열은 audit 가치가 있으므로 삭제/파괴적 변경을 피한다.

---

## 5) 테스트/품질 규칙 (SHOULD)

### 테스트 대상

테스트는 아래 세 가지에 집중한다. 그 외 영역은 테스트를 강제하지 않는다.

| 대상         | 예시                                      |
| ------------ | ----------------------------------------- |
| Util 함수    | 날짜 변환, 문자열 처리, 계산 유틸 등      |
| Parsing 로직 | 외부 API 응답 파싱, DTO 변환, 데이터 매핑 |
| UseCase      | Application Layer의 유스케이스 단위       |

### 작성 기준

1. `it()` 제목에 조건과 기대 결과를 한국어 문장으로 쓴다. (예: `it('blocker 가 null 이면 Blocker 라인을 출력하지 않는다')`)
   준비 → 실행 → 확인 순서로 쓰되, `// Given` 같은 단계 주석은 강제하지 않는다. 케이스가 왜 필요한지는 주석으로 남긴다.
2. UseCase 테스트에서 외부 의존성(Repository, 외부 도메인 서비스)은 Mock/Stub으로 처리한다.
3. 회귀 버그는 재발 방지 테스트를 우선 추가한다.
4. 가끔만 실패하는(flaky) 테스트는 `it.skip`·고정 대기(`sleep`)·통과할 때까지 재실행으로 덮지 않고 원인을 고친다.
   불안정한 테스트를 그냥 두면 실패를 보고도 "또 그거겠지"하고 재실행하는 습관이 생겨 진짜 회귀를 놓친다.
   원인을 끝내 못 찾아 격리하거나 지울 때는 주석이나 커밋 본문에 이유, 사라지는 보호 범위, 다시 살릴 조건을 남긴다.

---

## 6) 공통 응답 규칙

성공/실패 판단은 HTTP Status Code를 기준으로 한다.
공통 응답은 아래 형태를 기본으로 한다.

`code`는 비즈니스 결과 코드로 HTTP Status Code와 별개로 세부 결과를 표현한다.
값은 `ResponseCode` enum(`src/common/exception/response-code.enum.ts`)에서 고른다. 성공 시 `"SUCCESS"`, 실패 시 도메인 의미를 담은 `UPPER_SNAKE_CASE`를 사용한다. (예: `"CRAWL_TARGET_NOT_FOUND"`, `"PM_AGENT_INVALID_MODEL_OUTPUT"`)

```ts
// src/common/response/api-response.type.ts
type ApiResponse<T> = {
  code: ResponseCode;
  message: string;
  data: T | null;
  meta?: {
    requestId?: string;
  };
};
```

### 에러 응답 예시

```ts
// 400 Bad Request
{
  "code": "INVALID_CRAWL_URL",
  "message": "유효하지 않은 크롤링 URL입니다: not-a-url",
  "data": null
}

// 404 Not Found
{
  "code": "CRAWL_TARGET_NOT_FOUND",
  "message": "복구 불가능한 크롤링 대상 오류가 발생했습니다. (404) https://example.com/gone",
  "data": null
}
```

---

## 7) API 설계 규칙 (SHOULD)

### URI / HTTP Method

1. URI는 리소스 중심 명사로 설계하고, 동작은 HTTP Method로 표현한다.
2. URI는 소문자 kebab-case를 사용한다. (`/v1/crawl-jobs`)
3. HTTP Status Code는 의미에 맞게 사용한다.
4. 엔드포인트/DTO 네이밍은 일관된 REST 규칙을 따른다.

| 상황                       | Status Code |
| -------------------------- | ----------- |
| 조회 성공                  | 200         |
| 생성 성공                  | 201         |
| 삭제/업데이트 후 반환 없음 | 204         |
| 잘못된 입력                | 400         |
| 인증 실패                  | 401         |
| 권한 없음                  | 403         |
| 리소스 없음                | 404         |
| 서버 오류                  | 500         |

### 버저닝

1. URI 경로에 버전을 포함한다. (`/v1/crawl-jobs`, `/v1/console`)
2. 하위 호환이 불가능한 변경은 버전을 올린다. 필드 추가 등 하위 호환 변경은 동일 버전에서 허용한다.

### 페이지네이션

1. 목록 조회 기본 방식은 커서 기반 페이지네이션을 사용한다.
2. 관리자 페이지 등 페이지 번호가 명시적으로 필요한 경우에 한해 offset 기반을 허용한다.

```ts
// 커서 기반 요청 파라미터
type CursorPaginationQuery = {
  cursor?: string; // 마지막으로 받은 아이템의 커서값
  limit?: number; // 기본값: 20, 최대: 100
};

// 커서 기반 응답 meta
type PaginationMeta = {
  nextCursor: string | null;
  hasNext: boolean;
};
```

## 8) Git 커밋 규칙 (MUST)

커밋 메시지는 아래 형식을 따른다.

```
<type>(<scope>): <subject>

[body - 선택]
[footer - 선택]
```

### Type

| type       | 용도                                  |
| ---------- | ------------------------------------- |
| `feat`     | 새로운 기능 추가                      |
| `fix`      | 버그 수정                             |
| `refactor` | 동작 변경 없는 코드 개선              |
| `test`     | 테스트 추가/수정                      |
| `docs`     | 문서 변경                             |
| `chore`    | 빌드, 설정, 의존성 변경               |
| `style`    | 포맷, 세미콜론 등 코드 의미 없는 변경 |

### 규칙

1. subject는 명령형 현재 시제로 작성한다. (`사용자 추가`, `인증 버그 수정`)
2. subject는 50자 이내로 작성한다.
3. Prettier/ESLint를 통과하지 못하는 코드는 커밋하지 않는다. 커밋 시점 hook 은 없으므로 커밋 전에 `pnpm lint:check` 를 직접 돌린다. PR 에서는 CI(`.github/workflows/ci.yml`)가 강제한다.

---

## 9) 환경변수 규칙 (MUST)

1. 시크릿, DB 접속 정보, 외부 API 키 등 모든 환경 의존 값은 환경변수로 관리한다. 코드에 하드코딩하지 않는다.
2. 환경변수는 NestJS `ConfigModule`을 통해 접근하고, 직접 `process.env`를 참조하지 않는다. 단, CLI provider 의 자식 프로세스 환경 구성처럼 NestJS DI 컨텍스트 밖에서 실행되는 격리 유틸(`cli-process.util.ts` 등)은 예외로 허용한다.
3. 환경변수는 `config/` 에서 스키마(`class-validator` 기반)로 검증한다. 앱 구동 시 필수 환경변수가 없으면 즉시 실패한다.
4. `.env` 파일은 git에 커밋하지 않는다. 필요한 키 목록은 문서에 명시해 관리한다.
5. 환경변수 이름은 `UPPER_SNAKE_CASE`를 사용한다.

---

## 10) 로깅 규칙 (SHOULD)

1. NestJS 기본 `Logger`를 사용한다. (JSON 구조화 로그 설정은 아직 없다 — `main.ts` 는 기본 로거 그대로다.)
2. 로그 레벨 기준:

| 레벨      | 용도                                           |
| --------- | ---------------------------------------------- |
| `error`   | 처리되지 않은 예외, 시스템 장애                |
| `warn`    | 비정상이지만 복구 가능한 상황                  |
| `log`     | 주요 비즈니스 이벤트 (에이전트 실행 완료, 승인 카드 발행 등) |
| `debug`   | 개발 시 흐름 추적용 (운영 환경에서는 비활성화) |
| `verbose` | 상세 디버깅 (로컬 전용)                        |

3. 로그는 Application Layer 이하(UseCase, Repository)에서 출력한다. Controller에서는 요청/응답 로그를 인터셉터로 처리한다.
4. 로그에 개인정보(비밀번호, 토큰, 주민번호 등)를 포함하지 않는다.
5. 에러 로그에는 stack trace를 포함한다.

---

## 11) 보안 규칙 (MUST)

1. 모든 외부 입력(Request Body, Query, Param)은 `class-validator`로 검증한다. 타입만으로 신뢰하지 않는다.
2. 인증(Authentication)은 Guard로, 인가(Authorization)는 Policy/Guard + Decorator 조합으로 처리한다.
3. SQL 쿼리는 ORM의 파라미터 바인딩을 사용한다. Raw query에 사용자 입력을 직접 삽입하지 않는다(SQL Injection 방지).
4. 응답에서 민감 정보(비밀번호 해시, 내부 ID 체계, 스택 트레이스 등)를 노출하지 않는다.
5. 시크릿/API 키는 코드와 로그에서 마스킹한다.
6. 패키지 취약점은 주기적으로 `pnpm audit`으로 점검한다. (이 레포는 pnpm 만 쓰며 `package-lock.json` 이 없어 `npm audit` 은 실패한다.)

---

## 12) 크롤링 & 스크래핑 특화 규칙 (MUST)

1. **인프라 종속성 분리**: 외부 HTML 문서 구조(DOM 제어, Cheerio 쿼리 등) 및 Puppeteer/Axios 등의 라이브러리에 의존하는 네트워크 코드는 **반드시 Infrastructure Layer**에만 위치해야 한다. 도메인 레이어는 크롤링 수단이 무엇인지 몰라야 한다.
2. **리소스 관리 (메모리 릭 방지)**: Puppeteer 사용 시 브라우저나 페이지 인스턴스는 사용 시 무조건 `try-finally` 구문을 활용하여 `close()`를 명시적으로 호출해 메모리 누수를 방지한다.
3. **차단 우회 및 재시도 (Rate Limit/Retry)**: 타겟 서버의 차단을 피하기 위해 BullMQ의 `backoff` 설정(지수 백오프)과 재시도(retries)를 활용한다. 429(Too Many Requests)나 일시적 500 에러는 재시도 처리하고, 404 처럼 재시도해도 결과가 같은 에러는 즉시 실패 처리한다.
4. **스레드/워커 동시성 관리**: 스크래핑 워커(Consumer)는 대상 서버에 무리를 주지 않도록 `@Processor`의 동시 처리 수(concurrency)를 서비스 제약에 맞게 조절한다.
5. **데이터 정합성 보장(Idempotency)**: 동일한 URL에 대한 크롤링 작업은 여러번 큐에서 실행되어도 DB에서 중복 저장되지 않도록 멱등성(Idempotency)을 보장하는 방식(예: UPSERT)으로 작성해야 한다.

---

## 13) 충돌 시 우선순위

1. 가독성
2. 도메인 정확성
3. 아키텍처 일관성
4. 성능 최적화

성능 최적화는 측정/프로파일링 근거 없이 가독성을 해치지 않는다.
