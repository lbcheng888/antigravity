/**
 * @fileoverview Types shared by `ActuatorClient` and the actuator handlers that
 * plug into it (actuator contract §4.2).
 *
 * Platform-free: no React, DOM, Electron, Node built-ins, or AUIT modules
 * outside this directory (enforced by deps_test.ts).
 */
import type { Message } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import type { Code } from '@connectrpc/connect';
import type {
  ActuatorErrorCode,
  ActuatorStatus,
  ActuatorStatusReport,
  DegradedReason,
  LeaseStatus,
  SubscribeAck,
} from '../../proto/actuator_pb';

export interface ActuatorLogger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface ActuatorStatusInit {
  status: ActuatorStatus;
  rootConversationId?: string;
  degradedReason?: DegradedReason;
  detail?: string;
}

export interface ActuatorHello<Hello extends Message> {
  hello: Hello;
  conversationIds: readonly string[];
  initialStatus?: ActuatorStatusInit;
}

export interface ActuatorBlobInput {
  name: string;
  mimeType: string;
  data: Uint8Array;
  widthPx?: number;
  heightPx?: number;
}

export type ActuatorDeliveryResult =
  | { status: 'delivered'; limitExceeded?: boolean }
  | { status: 'stopped'; limitExceeded?: boolean }
  | { status: 'expired'; limitExceeded?: boolean }
  | {
      status: 'rejected';
      code: Code;
      reason: string;
      limitExceeded?: boolean;
    };

export interface ActuatorRequestContext<Result extends Message> {
  readonly requestId: string;
  readonly isSettled: boolean;
  readonly abandoned: boolean;
  readonly signal: AbortSignal;
  fulfill(
    result: Result,
    blobs?: readonly ActuatorBlobInput[],
  ): Promise<ActuatorDeliveryResult>;
  fail(
    code: ActuatorErrorCode,
    message: string,
  ): Promise<ActuatorDeliveryResult>;
}

export interface ActuatorIncomingRequest<Req extends Message> {
  requestId: string;
  rootConversationId: string;
  cascadeId: string;
  deadlineUnixMs: number;
  redispatchable: boolean;
  attempt: number;
  payload: Req;
}

export type ActuatorNotice<Notice extends Message> =
  | { leaseStatus: LeaseStatus; payload?: undefined }
  | { payload: Notice; leaseStatus?: undefined };

export type ActuatorRegistrationState =
  | 'stopped'
  | 'connecting'
  | 'subscribed'
  | 'backoff'
  | 'unimplemented';

export interface ActuatorSubscribeFailedInfo {
  reason: string;
  state: 'backoff' | 'unimplemented';
  acked: boolean;
}

export interface ActuatorUpdate<Hello extends Message> {
  hello?: Hello;
  conversationIds?: readonly string[];
}

export interface ActuatorRegistration<Hello extends Message> {
  readonly actuatorType: string;
  readonly actuatorId: string;
  readonly state: ActuatorRegistrationState;
  readonly activePauses: readonly ActuatorStatusReport[];
  update(next: ActuatorUpdate<Hello>): Promise<void>;
  reportStatus(init: ActuatorStatusInit): Promise<void>;
  resubscribe(): void;
  unsubscribe(): Promise<void>;
}

export interface ActuatorHandlerSchemas<
  Hello extends Message,
  Req extends Message,
  Result extends Message,
  Notice extends Message = Message,
> {
  hello: GenMessage<Hello>;
  request: GenMessage<Req>;
  result: GenMessage<Result>;
  notice?: GenMessage<Notice>;
}

export interface ActuatorHandler<
  Hello extends Message = Message,
  Req extends Message = Message,
  Result extends Message = Message,
  Notice extends Message = Message,
> {
  readonly actuatorType: string;
  readonly actuatorId: string;
  readonly actuatorTypeVersion: number;
  readonly schemas: ActuatorHandlerSchemas<Hello, Req, Result, Notice>;
  hello(): ActuatorHello<Hello> | Promise<ActuatorHello<Hello>>;
  onRequest(
    request: ActuatorIncomingRequest<Req>,
    ctx: ActuatorRequestContext<Result>,
  ): void | Promise<void>;
  onSubscribed?(
    ack: SubscribeAck,
    replaying: readonly ActuatorStatusReport[],
  ): void;
  onStreamLost?(reason: string): void;
  onSubscribeFailed?(info: ActuatorSubscribeFailedInfo): void;
  onNotice?(notice: ActuatorNotice<Notice>): void;
}
