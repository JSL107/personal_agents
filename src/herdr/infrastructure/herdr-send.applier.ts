import { Inject, Injectable } from '@nestjs/common';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { ApplyResult } from '../../preview-gate/domain/apply-result.type';
import { PreviewApplier } from '../../preview-gate/domain/port/preview-applier.port';
import {
  PREVIEW_KIND,
  PreviewAction,
} from '../../preview-gate/domain/preview-action.type';
import { HerdrException } from '../domain/herdr.exception';
import { findSendBlocker } from '../domain/herdr-alert';
import { HerdrErrorCode } from '../domain/herdr-error-code.enum';
import { parseSendPayload } from '../domain/herdr-message.parser';
import { findTextProblem } from '../domain/herdr-send-text';
import {
  HERDR_TERMINAL_PORT,
  HerdrTerminalPort,
} from '../domain/port/herdr-terminal.port';

const rejected = (message: string): HerdrException =>
  new HerdrException({
    message,
    code: HerdrErrorCode.SEND_REJECTED,
    status: DomainStatus.PRECONDITION_FAILED,
  });

// 승인된 글을 터미널로 보내는 유일한 경로. 카드를 만든 뒤 상태가 바뀌었을 수 있어 다시 확인한다.
@Injectable()
export class HerdrSendApplier implements PreviewApplier {
  readonly kind = PREVIEW_KIND.HERDR_SEND;

  constructor(
    @Inject(HERDR_TERMINAL_PORT)
    private readonly terminals: HerdrTerminalPort,
  ) {}

  async apply(preview: PreviewAction): Promise<ApplyResult> {
    const payload = parseSendPayload(preview.payload);
    if (payload === null) {
      throw rejected('Herdr 전송 카드 내용을 읽지 못했어요.');
    }
    const { address, createdMs, text } = payload;
    const problem = findTextProblem(text);
    if (problem !== null) {
      throw rejected(problem);
    }
    const terminal = await this.terminals.get(address);
    const blocker = findSendBlocker(terminal);
    if (blocker !== null) {
      throw rejected(blocker);
    }
    if (terminal?.createdMs !== createdMs) {
      throw rejected('카드를 만들 때와 다른 터미널이라 보내지 않아요.');
    }
    await this.terminals.send({
      address,
      text,
      expectedState: terminal.state,
    });
    return { message: `Herdr \`${address}\` 에 보냈어요.`, artifacts: [] };
  }
}
