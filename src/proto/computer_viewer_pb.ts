// Copyright Exafunction, Inc.
//
// Payload messages of the `computer_viewer` actuator type (Phase 3 remote
// viewing): the loopback leg that relays a remote viewer's WebRTC offer from
// the Language Server to the desktop host on the same Mac, and its answer
// back. The viewer reaches the Language Server through remote control (its
// ComputerViewerService RPCs ride the authenticated remote-control channel);
// media goes peer to peer (or through TURN) between the viewer and the
// desktop host and never through the Language Server.
//
// Source of truth. The AGY Hub's proto/computer_viewer.proto is generated from
// this file by its SDK sync script (copybara:strip lines removed); never edit
// the copy by hand.

import type { Message } from '@bufbuild/protobuf';
import type { GenFile, GenMessage } from '@bufbuild/protobuf/codegenv2';
import { fileDesc, messageDesc } from '@bufbuild/protobuf/codegenv2';

/**
 * Describes the file computer_viewer.proto.
 */
export const file_computer_viewer: GenFile = fileDesc("ChVjb21wdXRlcl92aWV3ZXIucHJvdG8SF2V4YS5jb21wdXRlcl9wYXlsb2FkX3BiIlgKE0NvbXB1dGVyVmlld2VySGVsbG8SFAoMbWF4X3Nlc3Npb25zGAEgASgNEhQKDHZpZGVvX2NvZGVjcxgCIAMoCRIVCg1kZXNrdG9wX2xhYmVsGAMgASgJIu4BChVDb21wdXRlclZpZXdlclJlcXVlc3QSEgoKc2Vzc2lvbl9pZBgBIAEoCRI9CgVvZmZlchgCIAEoCzIsLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVmlld2VyT2ZmZXJIABI9CgVjbG9zZRgDIAEoCzIsLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVmlld2VyQ2xvc2VIABI9CgVyZW5ldxgEIAEoCzIsLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVmlld2VyUmVuZXdIAEIECgJvcCLZAQoTQ29tcHV0ZXJWaWV3ZXJPZmZlchILCgNzZHAYASABKAkSHAoUcm9vdF9jb252ZXJzYXRpb25faWQYAiABKAkSFwoPZXhwaXJlc191bml4X21zGAMgASgDEj8KC2ljZV9zZXJ2ZXJzGAQgAygLMiouZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJJY2VTZXJ2ZXISPQoGZGV2aWNlGAUgASgLMi0uZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJWaWV3ZXJEZXZpY2UiRwoRQ29tcHV0ZXJJY2VTZXJ2ZXISDAoEdXJscxgBIAMoCRIQCgh1c2VybmFtZRgCIAEoCRISCgpjcmVkZW50aWFsGAMgASgJImAKFENvbXB1dGVyVmlld2VyRGV2aWNlEhcKD3B1YmxpY19rZXlfc3BraRgBIAEoCRINCgVsYWJlbBgCIAEoCRINCgVub25jZRgDIAEoCRIRCglzaWduYXR1cmUYBCABKAkiLgoTQ29tcHV0ZXJWaWV3ZXJSZW5ldxIXCg9leHBpcmVzX3VuaXhfbXMYASABKAMiJQoTQ29tcHV0ZXJWaWV3ZXJDbG9zZRIOCgZyZWFzb24YASABKAkijQEKFENvbXB1dGVyVmlld2VyUmVzdWx0EhIKCmFuc3dlcl9zZHAYASABKAkSPgoHc3RyZWFtcxgCIAMoCzItLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVmlld2VyU3RyZWFtEhIKCmVycm9yX2NvZGUYAyABKAkSDQoFZXJyb3IYBCABKAkiTwoUQ29tcHV0ZXJWaWV3ZXJTdHJlYW0SEQoJc3RyZWFtX2lkGAEgASgJEhEKCWJ1bmRsZV9pZBgCIAEoCRIRCgl3aW5kb3dfaWQYAyABKA1iBnByb3RvMw");

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerHello
 */
export type ComputerViewerHello = Message<'exa.computer_payload_pb.ComputerViewerHello'> & {
  /**
   * @generated from field: scalar max_sessions = 1;
   */
  maxSessions: number;
  /**
   * @generated from field: repeated scalar video_codecs = 2;
   */
  videoCodecs: string[];
  /**
   * @generated from field: scalar desktop_label = 3;
   */
  desktopLabel: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerHello.
 * Use `create(ComputerViewerHelloSchema)` to create a new message.
 */
export const ComputerViewerHelloSchema: GenMessage<ComputerViewerHello> =
  messageDesc<ComputerViewerHello>(file_computer_viewer, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerRequest
 */
export type ComputerViewerRequest = Message<'exa.computer_payload_pb.ComputerViewerRequest'> & {
  /**
   * @generated from field: scalar session_id = 1;
   */
  sessionId: string;
  /**
   * @generated from oneof exa.computer_payload_pb.ComputerViewerRequest.op
   */
  op: { value: ComputerViewerOffer; case: 'offer' } | { value: ComputerViewerClose; case: 'close' } | { value: ComputerViewerRenew; case: 'renew' } | { case: undefined; value?: undefined };
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerRequest.
 * Use `create(ComputerViewerRequestSchema)` to create a new message.
 */
export const ComputerViewerRequestSchema: GenMessage<ComputerViewerRequest> =
  messageDesc<ComputerViewerRequest>(file_computer_viewer, 1);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerOffer
 */
export type ComputerViewerOffer = Message<'exa.computer_payload_pb.ComputerViewerOffer'> & {
  /**
   * @generated from field: scalar sdp = 1;
   */
  sdp: string;
  /**
   * @generated from field: scalar root_conversation_id = 2;
   */
  rootConversationId: string;
  /**
   * @generated from field: scalar expires_unix_ms = 3;
   */
  expiresUnixMs: bigint;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerIceServer ice_servers = 4;
   */
  iceServers: ComputerIceServer[];
  /**
   * @generated from field: exa.computer_payload_pb.ComputerViewerDevice device = 5;
   */
  device?: ComputerViewerDevice;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerOffer.
 * Use `create(ComputerViewerOfferSchema)` to create a new message.
 */
export const ComputerViewerOfferSchema: GenMessage<ComputerViewerOffer> =
  messageDesc<ComputerViewerOffer>(file_computer_viewer, 2);

/**
 * @generated from message exa.computer_payload_pb.ComputerIceServer
 */
export type ComputerIceServer = Message<'exa.computer_payload_pb.ComputerIceServer'> & {
  /**
   * @generated from field: repeated scalar urls = 1;
   */
  urls: string[];
  /**
   * @generated from field: scalar username = 2;
   */
  username: string;
  /**
   * @generated from field: scalar credential = 3;
   */
  credential: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerIceServer.
 * Use `create(ComputerIceServerSchema)` to create a new message.
 */
export const ComputerIceServerSchema: GenMessage<ComputerIceServer> =
  messageDesc<ComputerIceServer>(file_computer_viewer, 3);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerDevice
 */
export type ComputerViewerDevice = Message<'exa.computer_payload_pb.ComputerViewerDevice'> & {
  /**
   * @generated from field: scalar public_key_spki = 1;
   */
  publicKeySpki: string;
  /**
   * @generated from field: scalar label = 2;
   */
  label: string;
  /**
   * @generated from field: scalar nonce = 3;
   */
  nonce: string;
  /**
   * @generated from field: scalar signature = 4;
   */
  signature: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerDevice.
 * Use `create(ComputerViewerDeviceSchema)` to create a new message.
 */
export const ComputerViewerDeviceSchema: GenMessage<ComputerViewerDevice> =
  messageDesc<ComputerViewerDevice>(file_computer_viewer, 4);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerRenew
 */
export type ComputerViewerRenew = Message<'exa.computer_payload_pb.ComputerViewerRenew'> & {
  /**
   * @generated from field: scalar expires_unix_ms = 1;
   */
  expiresUnixMs: bigint;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerRenew.
 * Use `create(ComputerViewerRenewSchema)` to create a new message.
 */
export const ComputerViewerRenewSchema: GenMessage<ComputerViewerRenew> =
  messageDesc<ComputerViewerRenew>(file_computer_viewer, 5);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerClose
 */
export type ComputerViewerClose = Message<'exa.computer_payload_pb.ComputerViewerClose'> & {
  /**
   * @generated from field: scalar reason = 1;
   */
  reason: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerClose.
 * Use `create(ComputerViewerCloseSchema)` to create a new message.
 */
export const ComputerViewerCloseSchema: GenMessage<ComputerViewerClose> =
  messageDesc<ComputerViewerClose>(file_computer_viewer, 6);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerResult
 */
export type ComputerViewerResult = Message<'exa.computer_payload_pb.ComputerViewerResult'> & {
  /**
   * @generated from field: scalar answer_sdp = 1;
   */
  answerSdp: string;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerViewerStream streams = 2;
   */
  streams: ComputerViewerStream[];
  /**
   * @generated from field: scalar error_code = 3;
   */
  errorCode: string;
  /**
   * @generated from field: scalar error = 4;
   */
  error: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerResult.
 * Use `create(ComputerViewerResultSchema)` to create a new message.
 */
export const ComputerViewerResultSchema: GenMessage<ComputerViewerResult> =
  messageDesc<ComputerViewerResult>(file_computer_viewer, 7);

/**
 * @generated from message exa.computer_payload_pb.ComputerViewerStream
 */
export type ComputerViewerStream = Message<'exa.computer_payload_pb.ComputerViewerStream'> & {
  /**
   * @generated from field: scalar stream_id = 1;
   */
  streamId: string;
  /**
   * @generated from field: scalar bundle_id = 2;
   */
  bundleId: string;
  /**
   * @generated from field: scalar window_id = 3;
   */
  windowId: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerViewerStream.
 * Use `create(ComputerViewerStreamSchema)` to create a new message.
 */
export const ComputerViewerStreamSchema: GenMessage<ComputerViewerStream> =
  messageDesc<ComputerViewerStream>(file_computer_viewer, 8);
