// ActuatorService: the one wire protocol between the Language Server and its
// actuators (Hub renderer and main process, Jetski Web tab). Messages specific
// to an actuator type travel as google.protobuf.Any; each actuator type
// registers its own payload types.
//
// An actuator type names the medium being actuated ("browser", "computer",
// later "mobile"), never the host app: the AGY Hub and Jetski Web both serve
// "browser". Which app connected is client_name; host policy lives in the
// Language Server's startup configuration, not on the wire.

import type { Message } from '@bufbuild/protobuf';
import type { GenEnum, GenFile, GenMessage, GenService } from '@bufbuild/protobuf/codegenv2';
import { enumDesc, fileDesc, messageDesc, serviceDesc } from '@bufbuild/protobuf/codegenv2';
import type { Any } from '@bufbuild/protobuf/wkt';
import { file_google_protobuf_any } from '@bufbuild/protobuf/wkt';

/**
 * Describes the file actuator.proto.
 */
export const file_actuator: GenFile = fileDesc("Cg5hY3R1YXRvci5wcm90bxIPZXhhLmFjdHVhdG9yX3BiIv0CChBTdWJzY3JpYmVSZXF1ZXN0EhgKEHByb3RvY29sX3ZlcnNpb24YASABKA0SFQoNYWN0dWF0b3JfdHlwZRgCIAEoCRITCgthY3R1YXRvcl9pZBgDIAEoCRIdChVhY3R1YXRvcl90eXBlX3ZlcnNpb24YBCABKA0SIwoFaGVsbG8YBSABKAsyFC5nb29nbGUucHJvdG9idWYuQW55EhgKEGNvbnZlcnNhdGlvbl9pZHMYBiADKAkSPQoOaW5pdGlhbF9zdGF0dXMYByABKAsyJS5leGEuYWN0dWF0b3JfcGIuQWN0dWF0b3JTdGF0dXNSZXBvcnQSEwoLY2xpZW50X25hbWUYCCABKAkSFgoOY2xpZW50X3ZlcnNpb24YCSABKAkSGgoSY2xpZW50X2luc3RhbmNlX2lkGAogASgJEj0KDmluaXRpYWxfcGF1c2VzGAsgAygLMiUuZXhhLmFjdHVhdG9yX3BiLkFjdHVhdG9yU3RhdHVzUmVwb3J0ItkBCg1TZXJ2ZXJNZXNzYWdlEiwKA2FjaxgBIAEoCzIdLmV4YS5hY3R1YXRvcl9wYi5TdWJzY3JpYmVBY2tIABIzCgdyZXF1ZXN0GAIgASgLMiAuZXhhLmFjdHVhdG9yX3BiLkFjdHVhdG9yUmVxdWVzdEgAEikKBm5vdGljZRgDIAEoCzIXLmV4YS5hY3R1YXRvcl9wYi5Ob3RpY2VIABIvCgloZWFydGJlYXQYBCABKAsyGi5leGEuYWN0dWF0b3JfcGIuSGVhcnRiZWF0SABCCQoHbWVzc2FnZSLIAgoMU3Vic2NyaWJlQWNrEhMKC2FjdHVhdG9yX2lkGAEgASgJEhUKDXNlc3Npb25fdG9rZW4YAiABKAkSGAoQcHJvdG9jb2xfdmVyc2lvbhgDIAEoDRIhChlhY3R1YXRvcl90eXBlX3ZlcnNpb25fbWluGAQgASgNEiEKGWFjdHVhdG9yX3R5cGVfdmVyc2lvbl9tYXgYBSABKA0SIAoYYWN0dWF0b3JfdHlwZV9jb21wYXRpYmxlGAYgASgIEi8KBmxpbWl0cxgHIAEoCzIfLmV4YS5hY3R1YXRvcl9wYi5BY3R1YXRvckxpbWl0cxIbChNzZXJ2ZXJfdGltZV91bml4X21zGAggASgDEjwKDWFjdGl2ZV9wYXVzZXMYCSADKAsyJS5leGEuYWN0dWF0b3JfcGIuQWN0dWF0b3JTdGF0dXNSZXBvcnQiqQIKDkFjdHVhdG9yTGltaXRzEhQKDG1heF9pZF9ieXRlcxgBIAEoDRIcChRtYXhfY29udmVyc2F0aW9uX2lkcxgCIAEoDRIXCg9tYXhfaGVsbG9fYnl0ZXMYAyABKA0SGQoRbWF4X3BheWxvYWRfYnl0ZXMYBCABKA0SEQoJbWF4X2Jsb2JzGAUgASgNEhYKDm1heF9ibG9iX2J5dGVzGAYgASgNEhkKEW1heF9mdWxmaWxsX2J5dGVzGAcgASgNEhcKD21heF9lcnJvcl9ieXRlcxgIIAEoDRIYChBtYXhfZGV0YWlsX2J5dGVzGAkgASgNEh0KFW1heF9ibG9iX2RpbWVuc2lvbl9weBgKIAEoDRIXCg9ibG9iX21pbWVfdHlwZXMYCyADKAki2AEKD0FjdHVhdG9yUmVxdWVzdBISCgpyZXF1ZXN0X2lkGAEgASgJEhUKDWFjdHVhdG9yX3R5cGUYAiABKAkSHAoUcm9vdF9jb252ZXJzYXRpb25faWQYAyABKAkSEgoKY2FzY2FkZV9pZBgEIAEoCRIYChBkZWFkbGluZV91bml4X21zGAUgASgDEhYKDnJlZGlzcGF0Y2hhYmxlGAYgASgIEg8KB2F0dGVtcHQYByABKA0SJQoHcGF5bG9hZBgIIAEoCzIULmdvb2dsZS5wcm90b2J1Zi5BbnkiiAEKBk5vdGljZRIVCg1hY3R1YXRvcl90eXBlGAEgASgJEjQKDGxlYXNlX3N0YXR1cxgCIAEoCzIcLmV4YS5hY3R1YXRvcl9wYi5MZWFzZVN0YXR1c0gAEicKB3BheWxvYWQYAyABKAsyFC5nb29nbGUucHJvdG9idWYuQW55SABCCAoGbm90aWNlIsEBCgtMZWFzZVN0YXR1cxIcChRyb290X2NvbnZlcnNhdGlvbl9pZBgBIAEoCRIdChVvd25lcl9jb252ZXJzYXRpb25faWQYAiABKAkSGQoRb3duZXJfYWN0dWF0b3JfaWQYAyABKAkSEgoKZ2VuZXJhdGlvbhgEIAEoBBIUCgxhZ2VudF9hY3RpdmUYBSABKAgSFgoOcGF1c2VkX2J5X3VzZXIYBiABKAgSGAoQcmVmdXNlZF9ieV9mZW5jZRgHIAEoCCILCglIZWFydGJlYXQiswEKDVVwZGF0ZVJlcXVlc3QSFQoNYWN0dWF0b3JfdHlwZRgBIAEoCRITCgthY3R1YXRvcl9pZBgCIAEoCRIVCg1zZXNzaW9uX3Rva2VuGAMgASgJEiMKBWhlbGxvGAQgASgLMhQuZ29vZ2xlLnByb3RvYnVmLkFueRIgChhyZXBsYWNlX2NvbnZlcnNhdGlvbl9pZHMYBSABKAgSGAoQY29udmVyc2F0aW9uX2lkcxgGIAMoCSIQCg5VcGRhdGVSZXNwb25zZSJaCgRCbG9iEgwKBG5hbWUYASABKAkSEQoJbWltZV90eXBlGAIgASgJEgwKBGRhdGEYAyABKAwSEAoId2lkdGhfcHgYBCABKA0SEQoJaGVpZ2h0X3B4GAUgASgNIvIBCg5GdWxmaWxsUmVxdWVzdBISCgpyZXF1ZXN0X2lkGAEgASgJEhUKDWFjdHVhdG9yX3R5cGUYAiABKAkSEwoLYWN0dWF0b3JfaWQYAyABKAkSFQoNc2Vzc2lvbl90b2tlbhgEIAEoCRInCgdwYXlsb2FkGAUgASgLMhQuZ29vZ2xlLnByb3RvYnVmLkFueUgAEi8KBWVycm9yGAYgASgLMh4uZXhhLmFjdHVhdG9yX3BiLkFjdHVhdG9yRXJyb3JIABIkCgVibG9icxgHIAMoCzIVLmV4YS5hY3R1YXRvcl9wYi5CbG9iQgkKB291dGNvbWUiUgoNQWN0dWF0b3JFcnJvchIwCgRjb2RlGAEgASgOMiIuZXhhLmFjdHVhdG9yX3BiLkFjdHVhdG9yRXJyb3JDb2RlEg8KB21lc3NhZ2UYAiABKAkiEQoPRnVsZmlsbFJlc3BvbnNlIo8BChNSZXBvcnRTdGF0dXNSZXF1ZXN0EhUKDWFjdHVhdG9yX3R5cGUYASABKAkSEwoLYWN0dWF0b3JfaWQYAiABKAkSFQoNc2Vzc2lvbl90b2tlbhgDIAEoCRI1CgZzdGF0dXMYBCABKAsyJS5leGEuYWN0dWF0b3JfcGIuQWN0dWF0b3JTdGF0dXNSZXBvcnQizAEKFEFjdHVhdG9yU3RhdHVzUmVwb3J0Ei8KBnN0YXR1cxgBIAEoDjIfLmV4YS5hY3R1YXRvcl9wYi5BY3R1YXRvclN0YXR1cxIcChRyb290X2NvbnZlcnNhdGlvbl9pZBgCIAEoCRI4Cg9kZWdyYWRlZF9yZWFzb24YAyABKA4yHy5leGEuYWN0dWF0b3JfcGIuRGVncmFkZWRSZWFzb24SDgoGZGV0YWlsGAQgASgJEhsKE29ic2VydmVkX2F0X3VuaXhfbXMYBSABKAMiFgoUUmVwb3J0U3RhdHVzUmVzcG9uc2UqmAIKEUFjdHVhdG9yRXJyb3JDb2RlEiMKH0FDVFVBVE9SX0VSUk9SX0NPREVfVU5TUEVDSUZJRUQQABIrCidBQ1RVQVRPUl9FUlJPUl9DT0RFX1VOU1VQUE9SVEVEX1JFUVVFU1QQARInCiNBQ1RVQVRPUl9FUlJPUl9DT0RFX0lOVkFMSURfUkVRVUVTVBACEiUKIUFDVFVBVE9SX0VSUk9SX0NPREVfVVNFUl9UQUtFT1ZFUhADEhwKGEFDVFVBVE9SX0VSUk9SX0NPREVfQlVTWRAEEiEKHUFDVFVBVE9SX0VSUk9SX0NPREVfQUJBTkRPTkVEEAUSIAocQUNUVUFUT1JfRVJST1JfQ09ERV9JTlRFUk5BTBAGKu8BCg5BY3R1YXRvclN0YXR1cxIfChtBQ1RVQVRPUl9TVEFUVVNfVU5TUEVDSUZJRUQQABIbChdBQ1RVQVRPUl9TVEFUVVNfSEVBTFRIWRABEhwKGEFDVFVBVE9SX1NUQVRVU19ERUdSQURFRBACEiEKHUFDVFVBVE9SX1NUQVRVU19VU0VSX1RBS0VPVkVSEAMSHQoZQUNUVUFUT1JfU1RBVFVTX1VTRVJfU1RPUBAEEh8KG0FDVFVBVE9SX1NUQVRVU19VU0VSX1JFU1VNRRAFEh4KGkFDVFVBVE9SX1NUQVRVU19HT0lOR19BV0FZEAYq8QEKDkRlZ3JhZGVkUmVhc29uEh8KG0RFR1JBREVEX1JFQVNPTl9VTlNQRUNJRklFRBAAEioKJkRFR1JBREVEX1JFQVNPTl9FWEVDVVRPUl9OT1RfSU5TVEFMTEVEEAESKQolREVHUkFERURfUkVBU09OX0VYRUNVVE9SX0RJU0NPTk5FQ1RFRBACEiYKIkRFR1JBREVEX1JFQVNPTl9QRVJNSVNTSU9OX01JU1NJTkcQAxIkCiBERUdSQURFRF9SRUFTT05fRVhFQ1VUT1JfQ1JBU0hFRBAEEhkKFURFR1JBREVEX1JFQVNPTl9PVEhFUhAFMuECCg9BY3R1YXRvclNlcnZpY2USUgoJU3Vic2NyaWJlEiEuZXhhLmFjdHVhdG9yX3BiLlN1YnNjcmliZVJlcXVlc3QaHi5leGEuYWN0dWF0b3JfcGIuU2VydmVyTWVzc2FnZSIAMAESSwoGVXBkYXRlEh4uZXhhLmFjdHVhdG9yX3BiLlVwZGF0ZVJlcXVlc3QaHy5leGEuYWN0dWF0b3JfcGIuVXBkYXRlUmVzcG9uc2UiABJOCgdGdWxmaWxsEh8uZXhhLmFjdHVhdG9yX3BiLkZ1bGZpbGxSZXF1ZXN0GiAuZXhhLmFjdHVhdG9yX3BiLkZ1bGZpbGxSZXNwb25zZSIAEl0KDFJlcG9ydFN0YXR1cxIkLmV4YS5hY3R1YXRvcl9wYi5SZXBvcnRTdGF0dXNSZXF1ZXN0GiUuZXhhLmFjdHVhdG9yX3BiLlJlcG9ydFN0YXR1c1Jlc3BvbnNlIgBiBnByb3RvMw", [file_google_protobuf_any]);

/**
 * @generated from message exa.actuator_pb.SubscribeRequest
 */
export type SubscribeRequest = Message<'exa.actuator_pb.SubscribeRequest'> & {
  /**
   * @generated from field: scalar protocol_version = 1;
   */
  protocolVersion: number;
  /**
   * @generated from field: scalar actuator_type = 2;
   */
  actuatorType: string;
  /**
   * @generated from field: scalar actuator_id = 3;
   */
  actuatorId: string;
  /**
   * @generated from field: scalar actuator_type_version = 4;
   */
  actuatorTypeVersion: number;
  /**
   * @generated from field: google.protobuf.Any hello = 5;
   */
  hello?: Any;
  /**
   * @generated from field: repeated scalar conversation_ids = 6;
   */
  conversationIds: string[];
  /**
   * @generated from field: exa.actuator_pb.ActuatorStatusReport initial_status = 7;
   */
  initialStatus?: ActuatorStatusReport;
  /**
   * @generated from field: scalar client_name = 8;
   */
  clientName: string;
  /**
   * @generated from field: scalar client_version = 9;
   */
  clientVersion: string;
  /**
   * @generated from field: scalar client_instance_id = 10;
   */
  clientInstanceId: string;
  /**
   * @generated from field: repeated exa.actuator_pb.ActuatorStatusReport initial_pauses = 11;
   */
  initialPauses: ActuatorStatusReport[];
};

/**
 * Describes the message exa.actuator_pb.SubscribeRequest.
 * Use `create(SubscribeRequestSchema)` to create a new message.
 */
export const SubscribeRequestSchema: GenMessage<SubscribeRequest> =
  messageDesc<SubscribeRequest>(file_actuator, 0);

/**
 * @generated from message exa.actuator_pb.ServerMessage
 */
export type ServerMessage = Message<'exa.actuator_pb.ServerMessage'> & {
  /**
   * @generated from oneof exa.actuator_pb.ServerMessage.message
   */
  message: { value: SubscribeAck; case: 'ack' } | { value: ActuatorRequest; case: 'request' } | { value: Notice; case: 'notice' } | { value: Heartbeat; case: 'heartbeat' } | { case: undefined; value?: undefined };
};

/**
 * Describes the message exa.actuator_pb.ServerMessage.
 * Use `create(ServerMessageSchema)` to create a new message.
 */
export const ServerMessageSchema: GenMessage<ServerMessage> =
  messageDesc<ServerMessage>(file_actuator, 1);

/**
 * @generated from message exa.actuator_pb.SubscribeAck
 */
export type SubscribeAck = Message<'exa.actuator_pb.SubscribeAck'> & {
  /**
   * @generated from field: scalar actuator_id = 1;
   */
  actuatorId: string;
  /**
   * @generated from field: scalar session_token = 2;
   */
  sessionToken: string;
  /**
   * @generated from field: scalar protocol_version = 3;
   */
  protocolVersion: number;
  /**
   * @generated from field: scalar actuator_type_version_min = 4;
   */
  actuatorTypeVersionMin: number;
  /**
   * @generated from field: scalar actuator_type_version_max = 5;
   */
  actuatorTypeVersionMax: number;
  /**
   * @generated from field: scalar actuator_type_compatible = 6;
   */
  actuatorTypeCompatible: boolean;
  /**
   * @generated from field: exa.actuator_pb.ActuatorLimits limits = 7;
   */
  limits?: ActuatorLimits;
  /**
   * @generated from field: scalar server_time_unix_ms = 8;
   */
  serverTimeUnixMs: bigint;
  /**
   * @generated from field: repeated exa.actuator_pb.ActuatorStatusReport active_pauses = 9;
   */
  activePauses: ActuatorStatusReport[];
};

/**
 * Describes the message exa.actuator_pb.SubscribeAck.
 * Use `create(SubscribeAckSchema)` to create a new message.
 */
export const SubscribeAckSchema: GenMessage<SubscribeAck> =
  messageDesc<SubscribeAck>(file_actuator, 2);

/**
 * @generated from message exa.actuator_pb.ActuatorLimits
 */
export type ActuatorLimits = Message<'exa.actuator_pb.ActuatorLimits'> & {
  /**
   * @generated from field: scalar max_id_bytes = 1;
   */
  maxIdBytes: number;
  /**
   * @generated from field: scalar max_conversation_ids = 2;
   */
  maxConversationIds: number;
  /**
   * @generated from field: scalar max_hello_bytes = 3;
   */
  maxHelloBytes: number;
  /**
   * @generated from field: scalar max_payload_bytes = 4;
   */
  maxPayloadBytes: number;
  /**
   * @generated from field: scalar max_blobs = 5;
   */
  maxBlobs: number;
  /**
   * @generated from field: scalar max_blob_bytes = 6;
   */
  maxBlobBytes: number;
  /**
   * @generated from field: scalar max_fulfill_bytes = 7;
   */
  maxFulfillBytes: number;
  /**
   * @generated from field: scalar max_error_bytes = 8;
   */
  maxErrorBytes: number;
  /**
   * @generated from field: scalar max_detail_bytes = 9;
   */
  maxDetailBytes: number;
  /**
   * @generated from field: scalar max_blob_dimension_px = 10;
   */
  maxBlobDimensionPx: number;
  /**
   * @generated from field: repeated scalar blob_mime_types = 11;
   */
  blobMimeTypes: string[];
};

/**
 * Describes the message exa.actuator_pb.ActuatorLimits.
 * Use `create(ActuatorLimitsSchema)` to create a new message.
 */
export const ActuatorLimitsSchema: GenMessage<ActuatorLimits> =
  messageDesc<ActuatorLimits>(file_actuator, 3);

/**
 * @generated from message exa.actuator_pb.ActuatorRequest
 */
export type ActuatorRequest = Message<'exa.actuator_pb.ActuatorRequest'> & {
  /**
   * @generated from field: scalar request_id = 1;
   */
  requestId: string;
  /**
   * @generated from field: scalar actuator_type = 2;
   */
  actuatorType: string;
  /**
   * @generated from field: scalar root_conversation_id = 3;
   */
  rootConversationId: string;
  /**
   * @generated from field: scalar cascade_id = 4;
   */
  cascadeId: string;
  /**
   * @generated from field: scalar deadline_unix_ms = 5;
   */
  deadlineUnixMs: bigint;
  /**
   * @generated from field: scalar redispatchable = 6;
   */
  redispatchable: boolean;
  /**
   * @generated from field: scalar attempt = 7;
   */
  attempt: number;
  /**
   * @generated from field: google.protobuf.Any payload = 8;
   */
  payload?: Any;
};

/**
 * Describes the message exa.actuator_pb.ActuatorRequest.
 * Use `create(ActuatorRequestSchema)` to create a new message.
 */
export const ActuatorRequestSchema: GenMessage<ActuatorRequest> =
  messageDesc<ActuatorRequest>(file_actuator, 4);

/**
 * @generated from message exa.actuator_pb.Notice
 */
export type Notice = Message<'exa.actuator_pb.Notice'> & {
  /**
   * @generated from field: scalar actuator_type = 1;
   */
  actuatorType: string;
  /**
   * @generated from oneof exa.actuator_pb.Notice.notice
   */
  notice: { value: LeaseStatus; case: 'leaseStatus' } | { value: Any; case: 'payload' } | { case: undefined; value?: undefined };
};

/**
 * Describes the message exa.actuator_pb.Notice.
 * Use `create(NoticeSchema)` to create a new message.
 */
export const NoticeSchema: GenMessage<Notice> =
  messageDesc<Notice>(file_actuator, 5);

/**
 * @generated from message exa.actuator_pb.LeaseStatus
 */
export type LeaseStatus = Message<'exa.actuator_pb.LeaseStatus'> & {
  /**
   * @generated from field: scalar root_conversation_id = 1;
   */
  rootConversationId: string;
  /**
   * @generated from field: scalar owner_conversation_id = 2;
   */
  ownerConversationId: string;
  /**
   * @generated from field: scalar owner_actuator_id = 3;
   */
  ownerActuatorId: string;
  /**
   * @generated from field: scalar generation = 4;
   */
  generation: bigint;
  /**
   * @generated from field: scalar agent_active = 5;
   */
  agentActive: boolean;
  /**
   * @generated from field: scalar paused_by_user = 6;
   */
  pausedByUser: boolean;
  /**
   * @generated from field: scalar refused_by_fence = 7;
   */
  refusedByFence: boolean;
};

/**
 * Describes the message exa.actuator_pb.LeaseStatus.
 * Use `create(LeaseStatusSchema)` to create a new message.
 */
export const LeaseStatusSchema: GenMessage<LeaseStatus> =
  messageDesc<LeaseStatus>(file_actuator, 6);

/**
 * @generated from message exa.actuator_pb.Heartbeat
 */
export type Heartbeat = Message<'exa.actuator_pb.Heartbeat'> & {};

/**
 * Describes the message exa.actuator_pb.Heartbeat.
 * Use `create(HeartbeatSchema)` to create a new message.
 */
export const HeartbeatSchema: GenMessage<Heartbeat> =
  messageDesc<Heartbeat>(file_actuator, 7);

/**
 * @generated from message exa.actuator_pb.UpdateRequest
 */
export type UpdateRequest = Message<'exa.actuator_pb.UpdateRequest'> & {
  /**
   * @generated from field: scalar actuator_type = 1;
   */
  actuatorType: string;
  /**
   * @generated from field: scalar actuator_id = 2;
   */
  actuatorId: string;
  /**
   * @generated from field: scalar session_token = 3;
   */
  sessionToken: string;
  /**
   * @generated from field: google.protobuf.Any hello = 4;
   */
  hello?: Any;
  /**
   * @generated from field: scalar replace_conversation_ids = 5;
   */
  replaceConversationIds: boolean;
  /**
   * @generated from field: repeated scalar conversation_ids = 6;
   */
  conversationIds: string[];
};

/**
 * Describes the message exa.actuator_pb.UpdateRequest.
 * Use `create(UpdateRequestSchema)` to create a new message.
 */
export const UpdateRequestSchema: GenMessage<UpdateRequest> =
  messageDesc<UpdateRequest>(file_actuator, 8);

/**
 * @generated from message exa.actuator_pb.UpdateResponse
 */
export type UpdateResponse = Message<'exa.actuator_pb.UpdateResponse'> & {};

/**
 * Describes the message exa.actuator_pb.UpdateResponse.
 * Use `create(UpdateResponseSchema)` to create a new message.
 */
export const UpdateResponseSchema: GenMessage<UpdateResponse> =
  messageDesc<UpdateResponse>(file_actuator, 9);

/**
 * @generated from message exa.actuator_pb.Blob
 */
export type Blob = Message<'exa.actuator_pb.Blob'> & {
  /**
   * @generated from field: scalar name = 1;
   */
  name: string;
  /**
   * @generated from field: scalar mime_type = 2;
   */
  mimeType: string;
  /**
   * @generated from field: scalar data = 3;
   */
  data: Uint8Array;
  /**
   * @generated from field: scalar width_px = 4;
   */
  widthPx: number;
  /**
   * @generated from field: scalar height_px = 5;
   */
  heightPx: number;
};

/**
 * Describes the message exa.actuator_pb.Blob.
 * Use `create(BlobSchema)` to create a new message.
 */
export const BlobSchema: GenMessage<Blob> =
  messageDesc<Blob>(file_actuator, 10);

/**
 * @generated from message exa.actuator_pb.FulfillRequest
 */
export type FulfillRequest = Message<'exa.actuator_pb.FulfillRequest'> & {
  /**
   * @generated from field: scalar request_id = 1;
   */
  requestId: string;
  /**
   * @generated from field: scalar actuator_type = 2;
   */
  actuatorType: string;
  /**
   * @generated from field: scalar actuator_id = 3;
   */
  actuatorId: string;
  /**
   * @generated from field: scalar session_token = 4;
   */
  sessionToken: string;
  /**
   * @generated from oneof exa.actuator_pb.FulfillRequest.outcome
   */
  outcome: { value: Any; case: 'payload' } | { value: ActuatorError; case: 'error' } | { case: undefined; value?: undefined };
  /**
   * @generated from field: repeated exa.actuator_pb.Blob blobs = 7;
   */
  blobs: Blob[];
};

/**
 * Describes the message exa.actuator_pb.FulfillRequest.
 * Use `create(FulfillRequestSchema)` to create a new message.
 */
export const FulfillRequestSchema: GenMessage<FulfillRequest> =
  messageDesc<FulfillRequest>(file_actuator, 11);

/**
 * @generated from message exa.actuator_pb.ActuatorError
 */
export type ActuatorError = Message<'exa.actuator_pb.ActuatorError'> & {
  /**
   * @generated from field: exa.actuator_pb.ActuatorErrorCode code = 1;
   */
  code: ActuatorErrorCode;
  /**
   * @generated from field: scalar message = 2;
   */
  message: string;
};

/**
 * Describes the message exa.actuator_pb.ActuatorError.
 * Use `create(ActuatorErrorSchema)` to create a new message.
 */
export const ActuatorErrorSchema: GenMessage<ActuatorError> =
  messageDesc<ActuatorError>(file_actuator, 12);

/**
 * @generated from message exa.actuator_pb.FulfillResponse
 */
export type FulfillResponse = Message<'exa.actuator_pb.FulfillResponse'> & {};

/**
 * Describes the message exa.actuator_pb.FulfillResponse.
 * Use `create(FulfillResponseSchema)` to create a new message.
 */
export const FulfillResponseSchema: GenMessage<FulfillResponse> =
  messageDesc<FulfillResponse>(file_actuator, 13);

/**
 * @generated from message exa.actuator_pb.ReportStatusRequest
 */
export type ReportStatusRequest = Message<'exa.actuator_pb.ReportStatusRequest'> & {
  /**
   * @generated from field: scalar actuator_type = 1;
   */
  actuatorType: string;
  /**
   * @generated from field: scalar actuator_id = 2;
   */
  actuatorId: string;
  /**
   * @generated from field: scalar session_token = 3;
   */
  sessionToken: string;
  /**
   * @generated from field: exa.actuator_pb.ActuatorStatusReport status = 4;
   */
  status?: ActuatorStatusReport;
};

/**
 * Describes the message exa.actuator_pb.ReportStatusRequest.
 * Use `create(ReportStatusRequestSchema)` to create a new message.
 */
export const ReportStatusRequestSchema: GenMessage<ReportStatusRequest> =
  messageDesc<ReportStatusRequest>(file_actuator, 14);

/**
 * @generated from message exa.actuator_pb.ActuatorStatusReport
 */
export type ActuatorStatusReport = Message<'exa.actuator_pb.ActuatorStatusReport'> & {
  /**
   * @generated from field: exa.actuator_pb.ActuatorStatus status = 1;
   */
  status: ActuatorStatus;
  /**
   * @generated from field: scalar root_conversation_id = 2;
   */
  rootConversationId: string;
  /**
   * @generated from field: exa.actuator_pb.DegradedReason degraded_reason = 3;
   */
  degradedReason: DegradedReason;
  /**
   * @generated from field: scalar detail = 4;
   */
  detail: string;
  /**
   * @generated from field: scalar observed_at_unix_ms = 5;
   */
  observedAtUnixMs: bigint;
};

/**
 * Describes the message exa.actuator_pb.ActuatorStatusReport.
 * Use `create(ActuatorStatusReportSchema)` to create a new message.
 */
export const ActuatorStatusReportSchema: GenMessage<ActuatorStatusReport> =
  messageDesc<ActuatorStatusReport>(file_actuator, 15);

/**
 * @generated from message exa.actuator_pb.ReportStatusResponse
 */
export type ReportStatusResponse = Message<'exa.actuator_pb.ReportStatusResponse'> & {};

/**
 * Describes the message exa.actuator_pb.ReportStatusResponse.
 * Use `create(ReportStatusResponseSchema)` to create a new message.
 */
export const ReportStatusResponseSchema: GenMessage<ReportStatusResponse> =
  messageDesc<ReportStatusResponse>(file_actuator, 16);

/**
 * @generated from enum exa.actuator_pb.ActuatorErrorCode
 */
export enum ActuatorErrorCode {
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_UNSUPPORTED_REQUEST = 1;
   */
  UNSUPPORTED_REQUEST = 1,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_INVALID_REQUEST = 2;
   */
  INVALID_REQUEST = 2,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_USER_TAKEOVER = 3;
   */
  USER_TAKEOVER = 3,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_BUSY = 4;
   */
  BUSY = 4,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_ABANDONED = 5;
   */
  ABANDONED = 5,
  /**
   * @generated from enum value: ACTUATOR_ERROR_CODE_INTERNAL = 6;
   */
  INTERNAL = 6,
}

/**
 * Describes the enum exa.actuator_pb.ActuatorErrorCode.
 */
export const ActuatorErrorCodeSchema: GenEnum<ActuatorErrorCode> =
  enumDesc<ActuatorErrorCode>(file_actuator, 0);

/**
 * @generated from enum exa.actuator_pb.ActuatorStatus
 */
export enum ActuatorStatus {
  /**
   * @generated from enum value: ACTUATOR_STATUS_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: ACTUATOR_STATUS_HEALTHY = 1;
   */
  HEALTHY = 1,
  /**
   * @generated from enum value: ACTUATOR_STATUS_DEGRADED = 2;
   */
  DEGRADED = 2,
  /**
   * @generated from enum value: ACTUATOR_STATUS_USER_TAKEOVER = 3;
   */
  USER_TAKEOVER = 3,
  /**
   * @generated from enum value: ACTUATOR_STATUS_USER_STOP = 4;
   */
  USER_STOP = 4,
  /**
   * @generated from enum value: ACTUATOR_STATUS_USER_RESUME = 5;
   */
  USER_RESUME = 5,
  /**
   * @generated from enum value: ACTUATOR_STATUS_GOING_AWAY = 6;
   */
  GOING_AWAY = 6,
}

/**
 * Describes the enum exa.actuator_pb.ActuatorStatus.
 */
export const ActuatorStatusSchema: GenEnum<ActuatorStatus> =
  enumDesc<ActuatorStatus>(file_actuator, 1);

/**
 * @generated from enum exa.actuator_pb.DegradedReason
 */
export enum DegradedReason {
  /**
   * @generated from enum value: DEGRADED_REASON_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: DEGRADED_REASON_EXECUTOR_NOT_INSTALLED = 1;
   */
  EXECUTOR_NOT_INSTALLED = 1,
  /**
   * @generated from enum value: DEGRADED_REASON_EXECUTOR_DISCONNECTED = 2;
   */
  EXECUTOR_DISCONNECTED = 2,
  /**
   * @generated from enum value: DEGRADED_REASON_PERMISSION_MISSING = 3;
   */
  PERMISSION_MISSING = 3,
  /**
   * @generated from enum value: DEGRADED_REASON_EXECUTOR_CRASHED = 4;
   */
  EXECUTOR_CRASHED = 4,
  /**
   * @generated from enum value: DEGRADED_REASON_OTHER = 5;
   */
  OTHER = 5,
}

/**
 * Describes the enum exa.actuator_pb.DegradedReason.
 */
export const DegradedReasonSchema: GenEnum<DegradedReason> =
  enumDesc<DegradedReason>(file_actuator, 2);

/**
 * @generated from service exa.actuator_pb.ActuatorService
 */
export const ActuatorService: GenService<{
  /**
   * @generated from rpc exa.actuator_pb.ActuatorService.Subscribe
   */
  subscribe: {
    methodKind: 'server_streaming';
    input: typeof SubscribeRequestSchema;
    output: typeof ServerMessageSchema;
  };
  /**
   * @generated from rpc exa.actuator_pb.ActuatorService.Update
   */
  update: {
    methodKind: 'unary';
    input: typeof UpdateRequestSchema;
    output: typeof UpdateResponseSchema;
  };
  /**
   * @generated from rpc exa.actuator_pb.ActuatorService.Fulfill
   */
  fulfill: {
    methodKind: 'unary';
    input: typeof FulfillRequestSchema;
    output: typeof FulfillResponseSchema;
  };
  /**
   * @generated from rpc exa.actuator_pb.ActuatorService.ReportStatus
   */
  reportStatus: {
    methodKind: 'unary';
    input: typeof ReportStatusRequestSchema;
    output: typeof ReportStatusResponseSchema;
  };
}> = serviceDesc(file_actuator, 0);
