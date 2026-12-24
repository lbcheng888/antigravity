// Copyright Exafunction, Inc.
//
// Payload messages of the "browser_viewer" actuator type, carried as
// google.protobuf.Any in the ActuatorService envelope
// (third_party/jetski/actuator_pb/actuator.proto). The viewer reaches the
// Language Server over the authenticated remote-control channel via
// BrowserViewerService; WebRTC media travels peer to peer (or via TURN)
// between the viewer and the Desktop Hub browser host without traversing the
// Language Server, with pull-paced frame reads as a fallback.
//
// Source of truth. The AGY Hub's vendored browser_viewer.proto is generated
// from this file by its SDK sync script (copybara:strip lines removed); keep
// this file self-contained with zero cross-file dependencies and never edit
// the vendored copy by hand.

import type { Message } from '@bufbuild/protobuf';
import type { GenEnum, GenFile, GenMessage } from '@bufbuild/protobuf/codegenv2';
import { enumDesc, fileDesc, messageDesc } from '@bufbuild/protobuf/codegenv2';

/**
 * Describes the file browser_viewer.proto.
 */
export const file_browser_viewer: GenFile = fileDesc("ChRicm93c2VyX3ZpZXdlci5wcm90bxIdZXhhLmJyb3dzZXJfdmlld2VyX3BheWxvYWRfcGIiigEKEkJyb3dzZXJWaWV3ZXJIZWxsbxIUCgxtYXhfc2Vzc2lvbnMYASABKA0SFAoMdmlkZW9fY29kZWNzGAIgAygJEhIKCmhvc3RfbGFiZWwYAyABKAkSFwoPc3VwcG9ydHNfd2VicnRjGAQgASgIEhsKE3N1cHBvcnRzX2ZyYW1lX3JlYWQYBSABKAgiegoWQnJvd3NlclZpZXdlckljZVNlcnZlchIMCgR1cmxzGAEgAygJEhUKCHVzZXJuYW1lGAIgASgJQgOAAQESFwoKY3JlZGVudGlhbBgDIAEoCUIDgAEBEiIKGmNyZWRlbnRpYWxfZXhwaXJlc191bml4X21zGAQgASgDIrUBCg5Ccm93c2VyVGFiSW5mbxIOCgZ0YWJfaWQYASABKAkSHAoUcm9vdF9jb252ZXJzYXRpb25faWQYAiABKAkSCwoDdXJsGAMgASgJEg0KBXRpdGxlGAQgASgJEg4KBmFjdGl2ZRgFIAEoCBIPCgdsb2FkaW5nGAYgASgIEhMKC2FnZW50X293bmVkGAcgASgIEhAKCHdpZHRoX3B4GAggASgNEhEKCWhlaWdodF9weBgJIAEoDSLYBQoXQnJvd3NlclZpZXdlcklucHV0RXZlbnQSSQoEa2luZBgBIAEoDjI7LmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJJbnB1dEV2ZW50LktpbmQSCQoBeBgCIAEoARIJCgF5GAMgASgBElIKBmJ1dHRvbhgEIAEoDjJCLmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJJbnB1dEV2ZW50Lk1vdXNlQnV0dG9uEg8KB2J1dHRvbnMYBSABKAUSEwoLY2xpY2tfY291bnQYBiABKAUSEQoJbW9kaWZpZXJzGAcgASgFEg8KB2RlbHRhX3gYCCABKAESDwoHZGVsdGFfeRgJIAEoARILCgNrZXkYCiABKAkSDAoEY29kZRgLIAEoCRIQCghrZXlfY29kZRgMIAEoBRIOCgZyZXBlYXQYDSABKAgSDAoEdGV4dBgOIAEoCSKjAQoES2luZBIUChBLSU5EX1VOU1BFQ0lGSUVEEAASFQoRS0lORF9QT0lOVEVSX0RPV04QARITCg9LSU5EX1BPSU5URVJfVVAQAhIVChFLSU5EX1BPSU5URVJfTU9WRRADEg4KCktJTkRfV0hFRUwQBBIRCg1LSU5EX0tFWV9ET1dOEAUSDwoLS0lORF9LRVlfVVAQBhIOCgpLSU5EX1BBU1RFEAciuwEKC01vdXNlQnV0dG9uEhwKGE1PVVNFX0JVVFRPTl9VTlNQRUNJRklFRBAAEhUKEU1PVVNFX0JVVFRPTl9OT05FEAESFQoRTU9VU0VfQlVUVE9OX0xFRlQQAhIXChNNT1VTRV9CVVRUT05fTUlERExFEAMSFgoSTU9VU0VfQlVUVE9OX1JJR0hUEAQSFQoRTU9VU0VfQlVUVE9OX0JBQ0sQBRIYChRNT1VTRV9CVVRUT05fRk9SV0FSRBAGIr4KChRCcm93c2VyVmlld2VyUmVxdWVzdBIXCgpzZXNzaW9uX2lkGAEgASgJQgOAAQESSgoFb2ZmZXIYAiABKAsyOS5leGEuYnJvd3Nlcl92aWV3ZXJfcGF5bG9hZF9wYi5Ccm93c2VyVmlld2VyUmVxdWVzdC5PZmZlckgAEkoKBXJlbmV3GAMgASgLMjkuZXhhLmJyb3dzZXJfdmlld2VyX3BheWxvYWRfcGIuQnJvd3NlclZpZXdlclJlcXVlc3QuUmVuZXdIABJKCgVjbG9zZRgEIAEoCzI5LmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJSZXF1ZXN0LkNsb3NlSAASUQoJbGlzdF90YWJzGAUgASgLMjwuZXhhLmJyb3dzZXJfdmlld2VyX3BheWxvYWRfcGIuQnJvd3NlclZpZXdlclJlcXVlc3QuTGlzdFRhYnNIABJOCgdjb250cm9sGAYgASgLMjsuZXhhLmJyb3dzZXJfdmlld2VyX3BheWxvYWRfcGIuQnJvd3NlclZpZXdlclJlcXVlc3QuQ29udHJvbEgAElMKCnJlYWRfZnJhbWUYByABKAsyPS5leGEuYnJvd3Nlcl92aWV3ZXJfcGF5bG9hZF9wYi5Ccm93c2VyVmlld2VyUmVxdWVzdC5SZWFkRnJhbWVIABJXCgx0YWtlX2NvbnRyb2wYCCABKAsyPy5leGEuYnJvd3Nlcl92aWV3ZXJfcGF5bG9hZF9wYi5Ccm93c2VyVmlld2VyUmVxdWVzdC5UYWtlQ29udHJvbEgAEl0KD3JlbGVhc2VfY29udHJvbBgJIAEoCzJCLmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJSZXF1ZXN0LlJlbGVhc2VDb250cm9sSAAajgEKBU9mZmVyEhAKA3NkcBgBIAEoCUIDgAEBEg4KBnRhYl9pZBgCIAEoCRIXCg9leHBpcmVzX3VuaXhfbXMYAyABKAMSSgoLaWNlX3NlcnZlcnMYBCADKAsyNS5leGEuYnJvd3Nlcl92aWV3ZXJfcGF5bG9hZF9wYi5Ccm93c2VyVmlld2VySWNlU2VydmVyGiAKBVJlbmV3EhcKD2V4cGlyZXNfdW5peF9tcxgBIAEoAxoXCgVDbG9zZRIOCgZyZWFzb24YASABKAkaCgoITGlzdFRhYnMa2gEKB0NvbnRyb2wSDgoGdGFiX2lkGAEgASgJEkkKBmFjdGlvbhgCIAEoDjI5LmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJDb250cm9sQWN0aW9uEgsKA3VybBgDIAEoCRJLCgtpbnB1dF9ldmVudBgEIAEoCzI2LmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJWaWV3ZXJJbnB1dEV2ZW50EhoKDWNvbnRyb2xfdG9rZW4YBSABKAlCA4ABARpICglSZWFkRnJhbWUSDgoGdGFiX2lkGAEgASgJEhQKDG1heF93aWR0aF9weBgCIAEoDRIVCg1tYXhfaGVpZ2h0X3B4GAMgASgNGjYKC1Rha2VDb250cm9sEg4KBnRhYl9pZBgBIAEoCRIXCg9leHBpcmVzX3VuaXhfbXMYAiABKAMaPAoOUmVsZWFzZUNvbnRyb2wSDgoGdGFiX2lkGAEgASgJEhoKDWNvbnRyb2xfdG9rZW4YAiABKAlCA4ABAUIECgJvcCKyAgoTQnJvd3NlclZpZXdlclJlc3VsdBISCgplcnJvcl9jb2RlGAEgASgJEg0KBWVycm9yGAIgASgJEhcKCmFuc3dlcl9zZHAYAyABKAlCA4ABARIRCglzdHJlYW1faWQYBCABKAkSOwoEdGFicxgFIAMoCzItLmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJUYWJJbmZvEjoKA3RhYhgGIAEoCzItLmV4YS5icm93c2VyX3ZpZXdlcl9wYXlsb2FkX3BiLkJyb3dzZXJUYWJJbmZvEhoKDWNvbnRyb2xfdG9rZW4YByABKAlCA4ABARIfChdjb250cm9sX2V4cGlyZXNfdW5peF9tcxgIIAEoAxIWCg5jb250cm9sX2FjdGl2ZRgJIAEoCCrLAgoaQnJvd3NlclZpZXdlckNvbnRyb2xBY3Rpb24SLQopQlJPV1NFUl9WSUVXRVJfQ09OVFJPTF9BQ1RJT05fVU5TUEVDSUZJRUQQABImCiJCUk9XU0VSX1ZJRVdFUl9DT05UUk9MX0FDVElPTl9TVE9QEAESKgomQlJPV1NFUl9WSUVXRVJfQ09OVFJPTF9BQ1RJT05fTkFWSUdBVEUQAhImCiJCUk9XU0VSX1ZJRVdFUl9DT05UUk9MX0FDVElPTl9CQUNLEAMSKQolQlJPV1NFUl9WSUVXRVJfQ09OVFJPTF9BQ1RJT05fRk9SV0FSRBAEEigKJEJST1dTRVJfVklFV0VSX0NPTlRST0xfQUNUSU9OX1JFTE9BRBAFEi0KKUJST1dTRVJfVklFV0VSX0NPTlRST0xfQUNUSU9OX0lOUFVUX0VWRU5UEAZiBnByb3RvMw");

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerHello
 */
export type BrowserViewerHello = Message<'exa.browser_viewer_payload_pb.BrowserViewerHello'> & {
  /**
   * @generated from field: scalar max_sessions = 1;
   */
  maxSessions: number;
  /**
   * @generated from field: repeated scalar video_codecs = 2;
   */
  videoCodecs: string[];
  /**
   * @generated from field: scalar host_label = 3;
   */
  hostLabel: string;
  /**
   * @generated from field: scalar supports_webrtc = 4;
   */
  supportsWebrtc: boolean;
  /**
   * @generated from field: scalar supports_frame_read = 5;
   */
  supportsFrameRead: boolean;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerHello.
 * Use `create(BrowserViewerHelloSchema)` to create a new message.
 */
export const BrowserViewerHelloSchema: GenMessage<BrowserViewerHello> =
  messageDesc<BrowserViewerHello>(file_browser_viewer, 0);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerIceServer
 */
export type BrowserViewerIceServer = Message<'exa.browser_viewer_payload_pb.BrowserViewerIceServer'> & {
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
  /**
   * @generated from field: scalar credential_expires_unix_ms = 4;
   */
  credentialExpiresUnixMs: bigint;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerIceServer.
 * Use `create(BrowserViewerIceServerSchema)` to create a new message.
 */
export const BrowserViewerIceServerSchema: GenMessage<BrowserViewerIceServer> =
  messageDesc<BrowserViewerIceServer>(file_browser_viewer, 1);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserTabInfo
 */
export type BrowserTabInfo = Message<'exa.browser_viewer_payload_pb.BrowserTabInfo'> & {
  /**
   * @generated from field: scalar tab_id = 1;
   */
  tabId: string;
  /**
   * @generated from field: scalar root_conversation_id = 2;
   */
  rootConversationId: string;
  /**
   * @generated from field: scalar url = 3;
   */
  url: string;
  /**
   * @generated from field: scalar title = 4;
   */
  title: string;
  /**
   * @generated from field: scalar active = 5;
   */
  active: boolean;
  /**
   * @generated from field: scalar loading = 6;
   */
  loading: boolean;
  /**
   * @generated from field: scalar agent_owned = 7;
   */
  agentOwned: boolean;
  /**
   * @generated from field: scalar width_px = 8;
   */
  widthPx: number;
  /**
   * @generated from field: scalar height_px = 9;
   */
  heightPx: number;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserTabInfo.
 * Use `create(BrowserTabInfoSchema)` to create a new message.
 */
export const BrowserTabInfoSchema: GenMessage<BrowserTabInfo> =
  messageDesc<BrowserTabInfo>(file_browser_viewer, 2);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerInputEvent
 */
export type BrowserViewerInputEvent = Message<'exa.browser_viewer_payload_pb.BrowserViewerInputEvent'> & {
  /**
   * @generated from field: exa.browser_viewer_payload_pb.BrowserViewerInputEvent.Kind kind = 1;
   */
  kind: BrowserViewerInputEvent_Kind;
  /**
   * @generated from field: scalar x = 2;
   */
  x: number;
  /**
   * @generated from field: scalar y = 3;
   */
  y: number;
  /**
   * @generated from field: exa.browser_viewer_payload_pb.BrowserViewerInputEvent.MouseButton button = 4;
   */
  button: BrowserViewerInputEvent_MouseButton;
  /**
   * @generated from field: scalar buttons = 5;
   */
  buttons: number;
  /**
   * @generated from field: scalar click_count = 6;
   */
  clickCount: number;
  /**
   * @generated from field: scalar modifiers = 7;
   */
  modifiers: number;
  /**
   * @generated from field: scalar delta_x = 8;
   */
  deltaX: number;
  /**
   * @generated from field: scalar delta_y = 9;
   */
  deltaY: number;
  /**
   * @generated from field: scalar key = 10;
   */
  key: string;
  /**
   * @generated from field: scalar code = 11;
   */
  code: string;
  /**
   * @generated from field: scalar key_code = 12;
   */
  keyCode: number;
  /**
   * @generated from field: scalar repeat = 13;
   */
  repeat: boolean;
  /**
   * @generated from field: scalar text = 14;
   */
  text: string;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerInputEvent.
 * Use `create(BrowserViewerInputEventSchema)` to create a new message.
 */
export const BrowserViewerInputEventSchema: GenMessage<BrowserViewerInputEvent> =
  messageDesc<BrowserViewerInputEvent>(file_browser_viewer, 3);

/**
 * @generated from enum exa.browser_viewer_payload_pb.BrowserViewerInputEvent.Kind
 */
export enum BrowserViewerInputEvent_Kind {
  /**
   * @generated from enum value: KIND_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: KIND_POINTER_DOWN = 1;
   */
  POINTER_DOWN = 1,
  /**
   * @generated from enum value: KIND_POINTER_UP = 2;
   */
  POINTER_UP = 2,
  /**
   * @generated from enum value: KIND_POINTER_MOVE = 3;
   */
  POINTER_MOVE = 3,
  /**
   * @generated from enum value: KIND_WHEEL = 4;
   */
  WHEEL = 4,
  /**
   * @generated from enum value: KIND_KEY_DOWN = 5;
   */
  KEY_DOWN = 5,
  /**
   * @generated from enum value: KIND_KEY_UP = 6;
   */
  KEY_UP = 6,
  /**
   * @generated from enum value: KIND_PASTE = 7;
   */
  PASTE = 7,
}

/**
 * Describes the enum exa.browser_viewer_payload_pb.BrowserViewerInputEvent.Kind.
 */
export const BrowserViewerInputEvent_KindSchema: GenEnum<BrowserViewerInputEvent_Kind> =
  enumDesc<BrowserViewerInputEvent_Kind>(file_browser_viewer, 3, 0);

/**
 * @generated from enum exa.browser_viewer_payload_pb.BrowserViewerInputEvent.MouseButton
 */
export enum BrowserViewerInputEvent_MouseButton {
  /**
   * @generated from enum value: MOUSE_BUTTON_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: MOUSE_BUTTON_NONE = 1;
   */
  NONE = 1,
  /**
   * @generated from enum value: MOUSE_BUTTON_LEFT = 2;
   */
  LEFT = 2,
  /**
   * @generated from enum value: MOUSE_BUTTON_MIDDLE = 3;
   */
  MIDDLE = 3,
  /**
   * @generated from enum value: MOUSE_BUTTON_RIGHT = 4;
   */
  RIGHT = 4,
  /**
   * @generated from enum value: MOUSE_BUTTON_BACK = 5;
   */
  BACK = 5,
  /**
   * @generated from enum value: MOUSE_BUTTON_FORWARD = 6;
   */
  FORWARD = 6,
}

/**
 * Describes the enum exa.browser_viewer_payload_pb.BrowserViewerInputEvent.MouseButton.
 */
export const BrowserViewerInputEvent_MouseButtonSchema: GenEnum<BrowserViewerInputEvent_MouseButton> =
  enumDesc<BrowserViewerInputEvent_MouseButton>(file_browser_viewer, 3, 1);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest
 */
export type BrowserViewerRequest = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest'> & {
  /**
   * @generated from field: scalar session_id = 1;
   */
  sessionId: string;
  /**
   * @generated from oneof exa.browser_viewer_payload_pb.BrowserViewerRequest.op
   */
  op: { value: BrowserViewerRequest_Offer; case: 'offer' } | { value: BrowserViewerRequest_Renew; case: 'renew' } | { value: BrowserViewerRequest_Close; case: 'close' } | { value: BrowserViewerRequest_ListTabs; case: 'listTabs' } | { value: BrowserViewerRequest_Control; case: 'control' } | { value: BrowserViewerRequest_ReadFrame; case: 'readFrame' } | { value: BrowserViewerRequest_TakeControl; case: 'takeControl' } | { value: BrowserViewerRequest_ReleaseControl; case: 'releaseControl' } | { case: undefined; value?: undefined };
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.
 * Use `create(BrowserViewerRequestSchema)` to create a new message.
 */
export const BrowserViewerRequestSchema: GenMessage<BrowserViewerRequest> =
  messageDesc<BrowserViewerRequest>(file_browser_viewer, 4);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.Offer
 */
export type BrowserViewerRequest_Offer = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.Offer'> & {
  /**
   * @generated from field: scalar sdp = 1;
   */
  sdp: string;
  /**
   * @generated from field: scalar tab_id = 2;
   */
  tabId: string;
  /**
   * @generated from field: scalar expires_unix_ms = 3;
   */
  expiresUnixMs: bigint;
  /**
   * @generated from field: repeated exa.browser_viewer_payload_pb.BrowserViewerIceServer ice_servers = 4;
   */
  iceServers: BrowserViewerIceServer[];
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.Offer.
 * Use `create(BrowserViewerRequest_OfferSchema)` to create a new message.
 */
export const BrowserViewerRequest_OfferSchema: GenMessage<BrowserViewerRequest_Offer> =
  messageDesc<BrowserViewerRequest_Offer>(file_browser_viewer, 4, 0);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.Renew
 */
export type BrowserViewerRequest_Renew = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.Renew'> & {
  /**
   * @generated from field: scalar expires_unix_ms = 1;
   */
  expiresUnixMs: bigint;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.Renew.
 * Use `create(BrowserViewerRequest_RenewSchema)` to create a new message.
 */
export const BrowserViewerRequest_RenewSchema: GenMessage<BrowserViewerRequest_Renew> =
  messageDesc<BrowserViewerRequest_Renew>(file_browser_viewer, 4, 1);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.Close
 */
export type BrowserViewerRequest_Close = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.Close'> & {
  /**
   * @generated from field: scalar reason = 1;
   */
  reason: string;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.Close.
 * Use `create(BrowserViewerRequest_CloseSchema)` to create a new message.
 */
export const BrowserViewerRequest_CloseSchema: GenMessage<BrowserViewerRequest_Close> =
  messageDesc<BrowserViewerRequest_Close>(file_browser_viewer, 4, 2);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.ListTabs
 */
export type BrowserViewerRequest_ListTabs = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.ListTabs'> & {};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.ListTabs.
 * Use `create(BrowserViewerRequest_ListTabsSchema)` to create a new message.
 */
export const BrowserViewerRequest_ListTabsSchema: GenMessage<BrowserViewerRequest_ListTabs> =
  messageDesc<BrowserViewerRequest_ListTabs>(file_browser_viewer, 4, 3);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.Control
 */
export type BrowserViewerRequest_Control = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.Control'> & {
  /**
   * @generated from field: scalar tab_id = 1;
   */
  tabId: string;
  /**
   * @generated from field: exa.browser_viewer_payload_pb.BrowserViewerControlAction action = 2;
   */
  action: BrowserViewerControlAction;
  /**
   * @generated from field: scalar url = 3;
   */
  url: string;
  /**
   * @generated from field: exa.browser_viewer_payload_pb.BrowserViewerInputEvent input_event = 4;
   */
  inputEvent?: BrowserViewerInputEvent;
  /**
   * @generated from field: scalar control_token = 5;
   */
  controlToken: string;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.Control.
 * Use `create(BrowserViewerRequest_ControlSchema)` to create a new message.
 */
export const BrowserViewerRequest_ControlSchema: GenMessage<BrowserViewerRequest_Control> =
  messageDesc<BrowserViewerRequest_Control>(file_browser_viewer, 4, 4);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.ReadFrame
 */
export type BrowserViewerRequest_ReadFrame = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.ReadFrame'> & {
  /**
   * @generated from field: scalar tab_id = 1;
   */
  tabId: string;
  /**
   * @generated from field: scalar max_width_px = 2;
   */
  maxWidthPx: number;
  /**
   * @generated from field: scalar max_height_px = 3;
   */
  maxHeightPx: number;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.ReadFrame.
 * Use `create(BrowserViewerRequest_ReadFrameSchema)` to create a new message.
 */
export const BrowserViewerRequest_ReadFrameSchema: GenMessage<BrowserViewerRequest_ReadFrame> =
  messageDesc<BrowserViewerRequest_ReadFrame>(file_browser_viewer, 4, 5);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.TakeControl
 */
export type BrowserViewerRequest_TakeControl = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.TakeControl'> & {
  /**
   * @generated from field: scalar tab_id = 1;
   */
  tabId: string;
  /**
   * @generated from field: scalar expires_unix_ms = 2;
   */
  expiresUnixMs: bigint;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.TakeControl.
 * Use `create(BrowserViewerRequest_TakeControlSchema)` to create a new message.
 */
export const BrowserViewerRequest_TakeControlSchema: GenMessage<BrowserViewerRequest_TakeControl> =
  messageDesc<BrowserViewerRequest_TakeControl>(file_browser_viewer, 4, 6);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerRequest.ReleaseControl
 */
export type BrowserViewerRequest_ReleaseControl = Message<'exa.browser_viewer_payload_pb.BrowserViewerRequest.ReleaseControl'> & {
  /**
   * @generated from field: scalar tab_id = 1;
   */
  tabId: string;
  /**
   * @generated from field: scalar control_token = 2;
   */
  controlToken: string;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerRequest.ReleaseControl.
 * Use `create(BrowserViewerRequest_ReleaseControlSchema)` to create a new message.
 */
export const BrowserViewerRequest_ReleaseControlSchema: GenMessage<BrowserViewerRequest_ReleaseControl> =
  messageDesc<BrowserViewerRequest_ReleaseControl>(file_browser_viewer, 4, 7);

/**
 * @generated from message exa.browser_viewer_payload_pb.BrowserViewerResult
 */
export type BrowserViewerResult = Message<'exa.browser_viewer_payload_pb.BrowserViewerResult'> & {
  /**
   * @generated from field: scalar error_code = 1;
   */
  errorCode: string;
  /**
   * @generated from field: scalar error = 2;
   */
  error: string;
  /**
   * @generated from field: scalar answer_sdp = 3;
   */
  answerSdp: string;
  /**
   * @generated from field: scalar stream_id = 4;
   */
  streamId: string;
  /**
   * @generated from field: repeated exa.browser_viewer_payload_pb.BrowserTabInfo tabs = 5;
   */
  tabs: BrowserTabInfo[];
  /**
   * @generated from field: exa.browser_viewer_payload_pb.BrowserTabInfo tab = 6;
   */
  tab?: BrowserTabInfo;
  /**
   * @generated from field: scalar control_token = 7;
   */
  controlToken: string;
  /**
   * @generated from field: scalar control_expires_unix_ms = 8;
   */
  controlExpiresUnixMs: bigint;
  /**
   * @generated from field: scalar control_active = 9;
   */
  controlActive: boolean;
};

/**
 * Describes the message exa.browser_viewer_payload_pb.BrowserViewerResult.
 * Use `create(BrowserViewerResultSchema)` to create a new message.
 */
export const BrowserViewerResultSchema: GenMessage<BrowserViewerResult> =
  messageDesc<BrowserViewerResult>(file_browser_viewer, 5);

/**
 * @generated from enum exa.browser_viewer_payload_pb.BrowserViewerControlAction
 */
export enum BrowserViewerControlAction {
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_STOP = 1;
   */
  STOP = 1,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_NAVIGATE = 2;
   */
  NAVIGATE = 2,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_BACK = 3;
   */
  BACK = 3,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_FORWARD = 4;
   */
  FORWARD = 4,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_RELOAD = 5;
   */
  RELOAD = 5,
  /**
   * @generated from enum value: BROWSER_VIEWER_CONTROL_ACTION_INPUT_EVENT = 6;
   */
  INPUT_EVENT = 6,
}

/**
 * Describes the enum exa.browser_viewer_payload_pb.BrowserViewerControlAction.
 */
export const BrowserViewerControlActionSchema: GenEnum<BrowserViewerControlAction> =
  enumDesc<BrowserViewerControlAction>(file_browser_viewer, 0);
