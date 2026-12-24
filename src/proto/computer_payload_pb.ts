// Copyright Exafunction, Inc.
//
// Payload messages of the `computer` actuator type for the shared
// ActuatorService. Messages only: the envelope (request ids, conversation ids,
// blobs, status, lease notices) is exa.actuator_pb.
//
// Source of truth. The AGY Hub's proto/computer_payload.proto is generated
// from this file by its SDK sync script (copybara:strip lines removed); never
// edit the copy by hand.
//
// R3, R4 and R5 in comments below are, in short: R3 the browser URL policy
// (ComputerUrlPolicy, fail-closed), R4 the app-confinement level the actuator
// enforces (ComputerHello.app_confinement_version), R5 idempotent redispatch
// of a repeated request ID. computeriface's package doc defines them.

import type { Message } from '@bufbuild/protobuf';
import type { GenEnum, GenFile, GenMessage } from '@bufbuild/protobuf/codegenv2';
import { enumDesc, fileDesc, messageDesc } from '@bufbuild/protobuf/codegenv2';

/**
 * Describes the file computer_payload.proto.
 */
export const file_computer_payload: GenFile = fileDesc("ChZjb21wdXRlcl9wYXlsb2FkLnByb3RvEhdleGEuY29tcHV0ZXJfcGF5bG9hZF9wYiKWAQoQQ29tcHV0ZXJHZW9tZXRyeRISCgpkaXNwbGF5X2lkGAEgASgNEhQKDHdpZHRoX3BvaW50cxgCIAEoARIVCg1oZWlnaHRfcG9pbnRzGAMgASgBEhQKDHdpZHRoX3BpeGVscxgEIAEoDRIVCg1oZWlnaHRfcGl4ZWxzGAUgASgNEhQKDHNjYWxlX2ZhY3RvchgGIAEoASJBCg5Db21wdXRlckdyYW50cxIVCg1hY2Nlc3NpYmlsaXR5GAEgASgIEhgKEHNjcmVlbl9yZWNvcmRpbmcYAiABKAgixAYKDUNvbXB1dGVySGVsbG8SPwoMbWFpbl9kaXNwbGF5GAEgASgLMikuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJHZW9tZXRyeRI3CgZncmFudHMYAiABKAsyJy5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlckdyYW50cxISCgpvc192ZXJzaW9uGAMgASgJEhYKDmhlbHBlcl92ZXJzaW9uGAQgASgJEh8KF2FwcF9jb25maW5lbWVudF92ZXJzaW9uGAUgASgNEhkKEWNvbmN1cnJlbnRfYWdlbnRzGAYgASgIEhcKD3N1cHBvcnRzX3NjcmlwdBgHIAEoCBIbChNzcGxpdF9zY3JpcHRfYnVkZ2V0GAggASgIEiUKHXNlbnNpdGl2ZV9hY3Rpb25fY29uZmlybWF0aW9uGAkgASgIEkoKFnBlcnNpc3RlZF9hcHBfcG9saWNpZXMYCiADKAsyKi5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlckFwcFBvbGljeRIPCgdheF9kaWZmGAsgASgIEhcKD2JhY2tncm91bmRfa2V5cxgMIAEoCBIbChN1bnN1cHBvcnRlZF9yZWFzb25zGA0gASgIEhcKD2ZvcmVncm91bmRfc3RlcBgOIAEoCBIaChJ3aW5kb3dfY29vcmRpbmF0ZXMYDyABKAgSIQoZYmFja2dyb3VuZF93aW5kb3dfcG9pbnRlchgQIAEoCBIWCg5kcmFnX3dheXBvaW50cxgRIAEoCBIXCg9iYWNrZ3JvdW5kX3R5cGUYEiABKAgSGQoRZm9yZWdyb3VuZF9hbHdheXMYEyABKAgSHwoXZXh0ZW5kZWRfd2luZG93X3BvaW50ZXIYFCABKAgSHAoUYmFja2dyb3VuZF9vcGVuX2ZpbGUYFSABKAgSFAoMYXBwX3ByZWNoZWNrGBYgASgIEg8KB2F4X21lbnUYFyABKAgSFQoNeGNvZGVfY29udHJvbBgYIAEoCBIfChdzeXN0ZW1fc2V0dGluZ3NfY29udHJvbBgZIAEoCBIfChdzY3JpcHRfY29udHJhY3RfdmVyc2lvbhgdIAEoDSLUAQoRQ29tcHV0ZXJBcHBQb2xpY3kSEQoJYnVuZGxlX2lkGAEgASgJEg8KB3RlYW1faWQYAiABKAkSEAoIcGxhdGZvcm0YAyABKAgSQQoGcG9saWN5GAQgASgOMjEuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJBcHBQb2xpY3kuUG9saWN5Eg0KBW5hbWVzGAUgAygJIjcKBlBvbGljeRIWChJQT0xJQ1lfVU5TUEVDSUZJRUQQABIKCgZBTFdBWVMQARIJCgVORVZFUhACIusECg5Db21wdXRlckFjdGlvbhI5CgR0eXBlGAEgASgOMisuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJBY3Rpb25UeXBlEhEKCWhhc19wb2ludBgCIAEoCBIQCgh4X3BvaW50cxgDIAEoARIQCgh5X3BvaW50cxgEIAEoARITCgt0b194X3BvaW50cxgFIAEoARITCgt0b195X3BvaW50cxgGIAEoARIRCgltb2RpZmllcnMYByADKAkSDAoEdGV4dBgIIAEoCRIMCgRrZXlzGAkgASgJEhEKCXNjcm9sbF9keBgKIAEoBRIRCglzY3JvbGxfZHkYCyABKAUSDwoHd2FpdF9tcxgMIAEoDRILCgNhcHAYDSABKAkSCwoDcmVmGA4gASgJEg8KB2NvbmZpcm0YDyABKAgSFwoPaW5jbHVkZV9tZW51YmFyGBAgASgIEhEKCXdpbmRvd19pZBgRIAEoDRJACgt2aXN1YWxfaGludBgSIAEoCzIrLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVmlzdWFsSGludBIkChxleHBlY3RlZF93aW5kb3dfd2lkdGhfcG9pbnRzGBMgASgBEiUKHWV4cGVjdGVkX3dpbmRvd19oZWlnaHRfcG9pbnRzGBQgASgBEjoKCnZpYV9wb2ludHMYFSADKAsyJi5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclBvaW50Eg8KB2hvbGRfbXMYFiABKA0SEQoJZmlsZV9wYXRoGBcgASgJEhEKCW1lbnVfcGF0aBgYIAMoCSIzCg1Db21wdXRlclBvaW50EhAKCHhfcG9pbnRzGAEgASgBEhAKCHlfcG9pbnRzGAIgASgBIioKEkNvbXB1dGVyVmlzdWFsSGludBIJCgF1GAEgASgBEgkKAXYYAiABKAEi/QYKD0NvbXB1dGVyUmVxdWVzdBIYChBsZWFzZV9nZW5lcmF0aW9uGAEgASgEEhsKE2V4cGVjdGVkX2Rpc3BsYXlfaWQYAiABKA0SHQoVZXhwZWN0ZWRfd2lkdGhfcG9pbnRzGAMgASgBEh4KFmV4cGVjdGVkX2hlaWdodF9wb2ludHMYBCABKAESOAoHYWN0aW9ucxgFIAMoCzInLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyQWN0aW9uEhUKDWNhcHR1cmVfYWZ0ZXIYBiABKAgSEQoJc2V0dGxlX21zGAcgASgNEiMKG21heF9zY3JlZW5zaG90X2xvbmdfZWRnZV9weBgIIAEoDRIRCglyZWFkX29ubHkYCSABKAgSGgoSYWxsb3dlZF9idW5kbGVfaWRzGAogAygJEj4KCnVybF9wb2xpY3kYCyABKAsyKi5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclVybFBvbGljeRISCgpmb3JlZ3JvdW5kGAwgASgIEhkKEWF4X3NuYXBzaG90X2FmdGVyGA0gASgIEhMKC2FjdG9yX2xhYmVsGA4gASgJEhkKEWxvY2tlZF9idW5kbGVfaWRzGA8gAygJEg4KBnNjcmlwdBgQIAEoCRI8CglwYXJrZWRfb3AYESABKAsyKS5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclBhcmtlZE9wEkoKEHJlcXVpcmVfYXBwcm92YWwYEiABKAsyMC5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlckFwcHJvdmFsUmVxdWVzdBIeChZjb25maXJtYXRpb25fc3VwcG9ydGVkGBMgASgIEiIKGmFsd2F5c19hZG1pdHRlZF9idW5kbGVfaWRzGBQgAygJEhsKE2F4X2Jhc2Vfc25hcHNob3RfaWQYFSABKAkSJAocZm9yZWdyb3VuZF9hbHdheXNfYnVuZGxlX2lkcxgWIAMoCRIUCgxyZXNvbHZlX2FwcHMYFyADKAkSHgoWaGFyZF9jb25maXJtYXRpb25fb25seRgYIAEoCBJGChFheF9iYXNlX3NuYXBzaG90cxgZIAMoCzIrLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyQXhCYXNlbGluZSJPChJDb21wdXRlckF4QmFzZWxpbmUSEQoJYnVuZGxlX2lkGAEgASgJEhEKCXdpbmRvd19pZBgCIAEoDRITCgtzbmFwc2hvdF9pZBgDIAEoCSLBAQoQQ29tcHV0ZXJQYXJrZWRPcBINCgVub25jZRgBIAEoDBJKCgtkaXNwb3NpdGlvbhgCIAEoDjI1LmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyUGFya2VkT3AuRGlzcG9zaXRpb24iUgoLRGlzcG9zaXRpb24SGwoXRElTUE9TSVRJT05fVU5TUEVDSUZJRUQQABILCgdFWEVDVVRFEAESCwoHRElTQ0FSRBACEgwKCERFQ0xJTkVEEAMiPAoXQ29tcHV0ZXJBcHByb3ZhbFJlcXVlc3QSEAoIY2F0ZWdvcnkYASABKAkSDwoHc3VtbWFyeRgCIAEoCSJfCgxDb21wdXRlclJlY3QSEAoIeF9wb2ludHMYASABKAESEAoIeV9wb2ludHMYAiABKAESFAoMd2lkdGhfcG9pbnRzGAMgASgBEhUKDWhlaWdodF9wb2ludHMYBCABKAEiowEKEUNvbXB1dGVyVXJsUG9saWN5Eg8KB2VuZm9yY2UYASABKAgSDQoFZXBvY2gYBiABKAQSHgoWcG9saWN5X2Jsb2NrZWRfZG9tYWlucxgHIAMoCUoECAIQBlIPYWxsb3dlZF9kb21haW5zUg9ibG9ja2VkX2RvbWFpbnNSFWJsb2NrX3ByaXZhdGVfbmV0d29ya1IPYWxsb3dlZF9zY2hlbWVzIpQBChNDb21wdXRlckJyb3dzZXJQYWdlEhEKCWJ1bmRsZV9pZBgBIAEoCRIMCgRob3N0GAIgASgJEgsKA3VybBgDIAEoCRI9Cgd2ZXJkaWN0GAQgASgOMiwuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJQYWdlVmVyZGljdBIQCghyZWRhY3RlZBgFIAEoCCK4AgoUQ29tcHV0ZXJBY3Rpb25SZXN1bHQSDQoFaW5kZXgYASABKA0SCgoCb2sYAiABKAgSEgoKZXJyb3JfY29kZRgDIAEoCRINCgVlcnJvchgEIAEoCRIaChJyZXNvbHZlZF9idW5kbGVfaWQYBSABKAkSFAoMYmxvY2tlZF9ob3N0GAYgASgJEjwKDXRhcmdldF9ib3VuZHMYByABKAsyJS5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclJlY3QSQQoLdW5zdXBwb3J0ZWQYCCABKAsyLC5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclVuc3VwcG9ydGVkEhQKDGJnX2FtYmlndW91cxgJIAEoCBIZChFyZXBlYXRfc3VwcHJlc3NlZBgKIAEoCCK+BQoTQ29tcHV0ZXJVbnN1cHBvcnRlZBJDCgZyZWFzb24YASABKA4yMy5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclVuc3VwcG9ydGVkLlJlYXNvbhJHCghmYWxsYmFjaxgCIAEoDjI1LmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyVW5zdXBwb3J0ZWQuRmFsbGJhY2sSDAoEY29kZRgDIAEoCRILCgNyZWYYBCABKAkivwIKBlJlYXNvbhIWChJSRUFTT05fVU5TUEVDSUZJRUQQABIQCgxOT19BWF9BQ1RJT04QARISCg5TSE9XX01FTlVfT05MWRACEhUKEVNFTEVDVElPTl9JR05PUkVEEAMSFwoTQ09ORklSTV9VTlNVUFBPUlRFRBAEEhYKEkJSSURHRV9VTkFWQUlMQUJMRRAFEg8KC09TX1VOVEVTVEVEEAYSEwoPQlJJREdFX0RFR1JBREVEEAcSFwoTTk9OX1NUQU5EQVJEX1dJTkRPVxAIEhcKE1dJTkRPV19VTklERU5USUZJRUQQCRISCg5UQVJHRVRfQ09WRVJFRBAKEhEKDUFQUF9GUk9OVE1PU1QQCxINCglVU0VSX0lETEUQDBIPCgtOT1RfRk9DVVNFRBANEhAKDFNFQ1VSRV9GSUVMRBAOIrsBCghGYWxsYmFjaxIYChRGQUxMQkFDS19VTlNQRUNJRklFRBAAEhEKDUZBTExCQUNLX05PTkUQARIXChNGQUxMQkFDS19SRVNOQVBTSE9UEAISGAoURkFMTEJBQ0tfQUxURVJOQVRJVkUQAxIcChhGQUxMQkFDS19GT1JFR1JPVU5EX1NURVAQBBIVChFGQUxMQkFDS19BU0tfVVNFUhAFEhoKFkZBTExCQUNLX1dBSVRfRk9SX1VTRVIQBiKSCgoOQ29tcHV0ZXJSZXN1bHQSCgoCb2sYASABKAgSEgoKZXJyb3JfY29kZRgCIAEoCRINCgVlcnJvchgDIAEoCRI+CgdyZXN1bHRzGAQgAygLMi0uZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJBY3Rpb25SZXN1bHQSGQoRY29tcGxldGVkX2FjdGlvbnMYBSABKA0SGwoTc2NyZWVuc2hvdF93aWR0aF9weBgGIAEoDRIcChRzY3JlZW5zaG90X2hlaWdodF9weBgHIAEoDRI7CghnZW9tZXRyeRgIIAEoCzIpLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyR2VvbWV0cnkSGAoQZm9jdXNlZF9hcHBfbmFtZRgJIAEoCRIZChFmb2N1c2VkX2J1bmRsZV9pZBgKIAEoCRITCgtmb2N1c2VkX3BpZBgLIAEoBRIcChRmb2N1c2VkX3dpbmRvd190aXRsZRgMIAEoCRJDCg1icm93c2VyX3BhZ2VzGA0gAygLMiwuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJCcm93c2VyUGFnZRIYChBheF9zbmFwc2hvdF90ZXh0GA4gASgJEkgKD3dpbmRvd19nZW9tZXRyeRgPIAEoCzIvLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyV2luZG93R2VvbWV0cnkSQwoNY29tcGxldGVkX29wcxgQIAMoCzIsLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyQ29tcGxldGVkT3ASGwoTdG90YWxfY29tcGxldGVkX29wcxgRIAEoDRIZChFzY3JpcHRfdmFsdWVfanNvbhgSIAEoCRJLChFleHRyYV9zY3JlZW5zaG90cxgTIAMoCzIwLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyTmFtZWRTY3JlZW5zaG90EhoKEm11dGF0aW5nX29wc19jb3VudBgUIAEoBRIWCg5yZWFkX29wc19jb3VudBgVIAEoBRJDCgxjb25maXJtYXRpb24YFiABKAsyLS5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlckNvbmZpcm1hdGlvbhIWCg5heF9zbmFwc2hvdF9pZBgXIAEoCRI4CgdheF9kaWZmGBggASgLMicuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJBeERpZmYSQQoLdW5zdXBwb3J0ZWQYGSABKAsyLC5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclVuc3VwcG9ydGVkEkMKDXJlc29sdmVkX2FwcHMYGiADKAsyLC5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclJlc29sdmVkQXBwElQKFnJ1bm5pbmdfYXBwX2NhbmRpZGF0ZXMYGyADKAsyNC5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlclJ1bm5pbmdBcHBDYW5kaWRhdGUSPAoJZmFpbGVkX29wGB0gASgLMikuZXhhLmNvbXB1dGVyX3BheWxvYWRfcGIuQ29tcHV0ZXJGYWlsZWRPcBIdChVheF9zbmFwc2hvdF9idW5kbGVfaWQYHiABKAkSHQoVYXhfc25hcHNob3Rfd2luZG93X2lkGB8gASgNIpkBChBDb21wdXRlckZhaWxlZE9wEgsKA3NlcRgBIAEoDRIOCgZtZXRob2QYAiABKAkSCwoDYXBwGAMgASgJEg4KBnRhcmdldBgEIAEoCRISCgplcnJvcl9jb2RlGAUgASgJEg8KB21lc3NhZ2UYBiABKAkSDAoEbGluZRgHIAEoDRIYChBhdHRlbXB0ZWRfcm91dGVzGAggAygJIoECChNDb21wdXRlclJlc29sdmVkQXBwEg0KBXF1ZXJ5GAEgASgJEkMKBnN0YXR1cxgCIAEoDjIzLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyUmVzb2x2ZWRBcHAuU3RhdHVzEhEKCWJ1bmRsZV9pZBgDIAEoCRIQCghhcHBfbmFtZRgEIAEoCSJxCgZTdGF0dXMSFgoSU1RBVFVTX1VOU1BFQ0lGSUVEEAASCQoFRk9VTkQQARINCglOT1RfRk9VTkQQAhIKCgZERU5JRUQQAxITCg9CTE9DS0VEX0JZX1VTRVIQBBIUChBIT1NURURfQllfREVOSUVEEAUiQgobQ29tcHV0ZXJSdW5uaW5nQXBwQ2FuZGlkYXRlEhEKCWJ1bmRsZV9pZBgBIAEoCRIQCghhcHBfbmFtZRgCIAEoCSJ1Cg5Db21wdXRlckF4RGlmZhIYChBiYXNlX3NuYXBzaG90X2lkGAEgASgJEjYKA29wcxgCIAMoCzIpLmV4YS5jb21wdXRlcl9wYXlsb2FkX3BiLkNvbXB1dGVyQXhEaWZmT3ASEQoJdHJ1bmNhdGVkGAMgASgIIr4BChBDb21wdXRlckF4RGlmZk9wEjwKBGtpbmQYASABKA4yLi5leGEuY29tcHV0ZXJfcGF5bG9hZF9wYi5Db21wdXRlckF4RGlmZk9wLktpbmQSCwoDcmVmGAIgASgJEgwKBGxpbmUYAyABKAkSEgoKcGFyZW50X3JlZhgEIAEoCSI9CgRLaW5kEhQKEEtJTkRfVU5TUEVDSUZJRUQQABIHCgNBREQQARIKCgZDSEFOR0UQAhIKCgZSRU1PVkUQAyK1AwoUQ29tcHV0ZXJDb25maXJtYXRpb24SDQoFbm9uY2UYASABKAwSDgoGc291cmNlGAIgASgJEg8KB3J1bGVfaWQYAyABKAkSEAoIY2F0ZWdvcnkYBCABKAkSEQoJYnVuZGxlX2lkGAUgASgJEhAKCGFwcF9uYW1lGAYgASgJEhEKCXdpbmRvd19pZBgHIAEoDRIUCgx3aW5kb3dfdGl0bGUYCCABKAkSDAoEcm9sZRgJIAEoCRIPCgdzdWJyb2xlGAogASgJEhIKCmlkZW50aWZpZXIYCyABKAkSDQoFbGFiZWwYDCABKAkSDgoGbWV0aG9kGA0gASgJEhcKD3BheWxvYWRfc3VtbWFyeRgOIAEoCRIZChFyZWNpcGllbnRfc3VtbWFyeRgPIAEoCRIUCgxob3N0X3N1bW1hcnkYECABKAkSFAoMc2VjdXJlX2ZpZWxkGBEgASgIEhMKC2JhdGNoX2NvdW50GBIgASgNEhcKD2V4cGlyZXNfdW5peF9tcxgXIAEoAxISCgpkaXNwbGF5X2lkGBggASgJEhMKC2Nhbl9hcHByb3ZlGBkgASgISgQIExAXIq4BChNDb21wdXRlckNvbXBsZXRlZE9wEgsKA3NlcRgBIAEoDRIOCgZtZXRob2QYAiABKAkSCwoDYXBwGAMgASgJEg4KBnRhcmdldBgEIAEoCRIOCgZzdGF0dXMYBSABKAkSFAoMYmdfYW1iaWd1b3VzGAYgASgIEhkKEXJlcGVhdF9zdXBwcmVzc2VkGAcgASgIEgsKA3ZpYRgLIAEoCRIPCgdvdXRjb21lGAwgASgJInAKF0NvbXB1dGVyTmFtZWRTY3JlZW5zaG90EgwKBG5hbWUYASABKAkSEgoKYmxvYl9pbmRleBgCIAEoDRIQCgh3aWR0aF9weBgDIAEoDRIRCgloZWlnaHRfcHgYBCABKA0SDgoGYXBwX2lkGAUgASgJIoEBChZDb21wdXRlcldpbmRvd0dlb21ldHJ5EhEKCXdpbmRvd19pZBgBIAEoDRIRCglidW5kbGVfaWQYAiABKAkSFAoMd2lkdGhfcG9pbnRzGAMgASgBEhUKDWhlaWdodF9wb2ludHMYBCABKAESFAoMc2NhbGVfZmFjdG9yGAUgASgBKqoHChJDb21wdXRlckFjdGlvblR5cGUSJAogQ09NUFVURVJfQUNUSU9OX1RZUEVfVU5TUEVDSUZJRUQQABIjCh9DT01QVVRFUl9BQ1RJT05fVFlQRV9TQ1JFRU5TSE9UEAESHgoaQ09NUFVURVJfQUNUSU9OX1RZUEVfQ0xJQ0sQAhIlCiFDT01QVVRFUl9BQ1RJT05fVFlQRV9ET1VCTEVfQ0xJQ0sQAxIkCiBDT01QVVRFUl9BQ1RJT05fVFlQRV9SSUdIVF9DTElDSxAEEh0KGUNPTVBVVEVSX0FDVElPTl9UWVBFX01PVkUQBRIdChlDT01QVVRFUl9BQ1RJT05fVFlQRV9EUkFHEAYSHQoZQ09NUFVURVJfQUNUSU9OX1RZUEVfVFlQRRAHEhwKGENPTVBVVEVSX0FDVElPTl9UWVBFX0tFWRAIEh8KG0NPTVBVVEVSX0FDVElPTl9UWVBFX1NDUk9MTBAJEh0KGUNPTVBVVEVSX0FDVElPTl9UWVBFX1dBSVQQChIiCh5DT01QVVRFUl9BQ1RJT05fVFlQRV9GT0NVU19BUFAQCxIhCh1DT01QVVRFUl9BQ1RJT05fVFlQRV9CSU5EX0FQUBAMEiQKIENPTVBVVEVSX0FDVElPTl9UWVBFX0FYX1NOQVBTSE9UEA0SIQodQ09NUFVURVJfQUNUSU9OX1RZUEVfQVhfUFJFU1MQDhIlCiFDT01QVVRFUl9BQ1RJT05fVFlQRV9BWF9TRVRfVkFMVUUQDxIiCh5DT01QVVRFUl9BQ1RJT05fVFlQRV9BWF9TRUxFQ1QQEBIiCh5DT01QVVRFUl9BQ1RJT05fVFlQRV9BWF9TQ1JPTEwQERIqCiZDT01QVVRFUl9BQ1RJT05fVFlQRV9XSU5ET1dfU0NSRUVOU0hPVBASEh8KG0NPTVBVVEVSX0FDVElPTl9UWVBFX0FYX0tFWRATEiIKHkNPTVBVVEVSX0FDVElPTl9UWVBFX0NMSUNLX1JFRhAUEiAKHENPTVBVVEVSX0FDVElPTl9UWVBFX0FYX1RZUEUQFRIlCiFDT01QVVRFUl9BQ1RJT05fVFlQRV9UUklQTEVfQ0xJQ0sQFhIlCiFDT01QVVRFUl9BQ1RJT05fVFlQRV9NSURETEVfQ0xJQ0sQFxIiCh5DT01QVVRFUl9BQ1RJT05fVFlQRV9PUEVOX0ZJTEUQGBIdChlDT01QVVRFUl9BQ1RJT05fVFlQRV9NRU5VEBkqowIKE0NvbXB1dGVyUGFnZVZlcmRpY3QSJQohQ09NUFVURVJfUEFHRV9WRVJESUNUX1VOU1BFQ0lGSUVEEAASIQodQ09NUFVURVJfUEFHRV9WRVJESUNUX0FMTE9XRUQQARIhCh1DT01QVVRFUl9QQUdFX1ZFUkRJQ1RfTkVVVFJBTBACEioKJkNPTVBVVEVSX1BBR0VfVkVSRElDVF9ORUVEU19QRVJNSVNTSU9OEAMSJAogQ09NUFVURVJfUEFHRV9WRVJESUNUX1VOUkVBREFCTEUQBRIoCiRDT01QVVRFUl9QQUdFX1ZFUkRJQ1RfUE9MSUNZX0JMT0NLRUQQBiIECAQQBCodQ09NUFVURVJfUEFHRV9WRVJESUNUX0JMT0NLRURiBnByb3RvMw");

/**
 * @generated from message exa.computer_payload_pb.ComputerGeometry
 */
export type ComputerGeometry = Message<'exa.computer_payload_pb.ComputerGeometry'> & {
  /**
   * @generated from field: scalar display_id = 1;
   */
  displayId: number;
  /**
   * @generated from field: scalar width_points = 2;
   */
  widthPoints: number;
  /**
   * @generated from field: scalar height_points = 3;
   */
  heightPoints: number;
  /**
   * @generated from field: scalar width_pixels = 4;
   */
  widthPixels: number;
  /**
   * @generated from field: scalar height_pixels = 5;
   */
  heightPixels: number;
  /**
   * @generated from field: scalar scale_factor = 6;
   */
  scaleFactor: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerGeometry.
 * Use `create(ComputerGeometrySchema)` to create a new message.
 */
export const ComputerGeometrySchema: GenMessage<ComputerGeometry> =
  messageDesc<ComputerGeometry>(file_computer_payload, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerGrants
 */
export type ComputerGrants = Message<'exa.computer_payload_pb.ComputerGrants'> & {
  /**
   * @generated from field: scalar accessibility = 1;
   */
  accessibility: boolean;
  /**
   * @generated from field: scalar screen_recording = 2;
   */
  screenRecording: boolean;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerGrants.
 * Use `create(ComputerGrantsSchema)` to create a new message.
 */
export const ComputerGrantsSchema: GenMessage<ComputerGrants> =
  messageDesc<ComputerGrants>(file_computer_payload, 1);

/**
 * @generated from message exa.computer_payload_pb.ComputerHello
 */
export type ComputerHello = Message<'exa.computer_payload_pb.ComputerHello'> & {
  /**
   * @generated from field: exa.computer_payload_pb.ComputerGeometry main_display = 1;
   */
  mainDisplay?: ComputerGeometry;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerGrants grants = 2;
   */
  grants?: ComputerGrants;
  /**
   * @generated from field: scalar os_version = 3;
   */
  osVersion: string;
  /**
   * @generated from field: scalar helper_version = 4;
   */
  helperVersion: string;
  /**
   * @generated from field: scalar app_confinement_version = 5;
   */
  appConfinementVersion: number;
  /**
   * @generated from field: scalar concurrent_agents = 6;
   */
  concurrentAgents: boolean;
  /**
   * @generated from field: scalar supports_script = 7;
   */
  supportsScript: boolean;
  /**
   * @generated from field: scalar split_script_budget = 8;
   */
  splitScriptBudget: boolean;
  /**
   * @generated from field: scalar sensitive_action_confirmation = 9;
   */
  sensitiveActionConfirmation: boolean;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerAppPolicy persisted_app_policies = 10;
   */
  persistedAppPolicies: ComputerAppPolicy[];
  /**
   * @generated from field: scalar ax_diff = 11;
   */
  axDiff: boolean;
  /**
   * @generated from field: scalar background_keys = 12;
   */
  backgroundKeys: boolean;
  /**
   * @generated from field: scalar unsupported_reasons = 13;
   */
  unsupportedReasons: boolean;
  /**
   * @generated from field: scalar foreground_step = 14;
   */
  foregroundStep: boolean;
  /**
   * @generated from field: scalar window_coordinates = 15;
   */
  windowCoordinates: boolean;
  /**
   * @generated from field: scalar background_window_pointer = 16;
   */
  backgroundWindowPointer: boolean;
  /**
   * @generated from field: scalar drag_waypoints = 17;
   */
  dragWaypoints: boolean;
  /**
   * @generated from field: scalar background_type = 18;
   */
  backgroundType: boolean;
  /**
   * @generated from field: scalar foreground_always = 19;
   */
  foregroundAlways: boolean;
  /**
   * @generated from field: scalar extended_window_pointer = 20;
   */
  extendedWindowPointer: boolean;
  /**
   * @generated from field: scalar background_open_file = 21;
   */
  backgroundOpenFile: boolean;
  /**
   * @generated from field: scalar app_precheck = 22;
   */
  appPrecheck: boolean;
  /**
   * @generated from field: scalar ax_menu = 23;
   */
  axMenu: boolean;
  /**
   * @generated from field: scalar xcode_control = 24;
   */
  xcodeControl: boolean;
  /**
   * @generated from field: scalar system_settings_control = 25;
   */
  systemSettingsControl: boolean;
  /**
   * @generated from field: scalar script_contract_version = 29;
   */
  scriptContractVersion: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerHello.
 * Use `create(ComputerHelloSchema)` to create a new message.
 */
export const ComputerHelloSchema: GenMessage<ComputerHello> =
  messageDesc<ComputerHello>(file_computer_payload, 2);

/**
 * @generated from message exa.computer_payload_pb.ComputerAppPolicy
 */
export type ComputerAppPolicy = Message<'exa.computer_payload_pb.ComputerAppPolicy'> & {
  /**
   * @generated from field: scalar bundle_id = 1;
   */
  bundleId: string;
  /**
   * @generated from field: scalar team_id = 2;
   */
  teamId: string;
  /**
   * @generated from field: scalar platform = 3;
   */
  platform: boolean;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerAppPolicy.Policy policy = 4;
   */
  policy: ComputerAppPolicy_Policy;
  /**
   * @generated from field: repeated scalar names = 5;
   */
  names: string[];
};

/**
 * Describes the message exa.computer_payload_pb.ComputerAppPolicy.
 * Use `create(ComputerAppPolicySchema)` to create a new message.
 */
export const ComputerAppPolicySchema: GenMessage<ComputerAppPolicy> =
  messageDesc<ComputerAppPolicy>(file_computer_payload, 3);

/**
 * @generated from enum exa.computer_payload_pb.ComputerAppPolicy.Policy
 */
export enum ComputerAppPolicy_Policy {
  /**
   * @generated from enum value: POLICY_UNSPECIFIED = 0;
   */
  POLICY_UNSPECIFIED = 0,
  /**
   * @generated from enum value: ALWAYS = 1;
   */
  ALWAYS = 1,
  /**
   * @generated from enum value: NEVER = 2;
   */
  NEVER = 2,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerAppPolicy.Policy.
 */
export const ComputerAppPolicy_PolicySchema: GenEnum<ComputerAppPolicy_Policy> =
  enumDesc<ComputerAppPolicy_Policy>(file_computer_payload, 3, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerAction
 */
export type ComputerAction = Message<'exa.computer_payload_pb.ComputerAction'> & {
  /**
   * @generated from field: exa.computer_payload_pb.ComputerActionType type = 1;
   */
  type: ComputerActionType;
  /**
   * @generated from field: scalar has_point = 2;
   */
  hasPoint: boolean;
  /**
   * @generated from field: scalar x_points = 3;
   */
  xPoints: number;
  /**
   * @generated from field: scalar y_points = 4;
   */
  yPoints: number;
  /**
   * @generated from field: scalar to_x_points = 5;
   */
  toXPoints: number;
  /**
   * @generated from field: scalar to_y_points = 6;
   */
  toYPoints: number;
  /**
   * @generated from field: repeated scalar modifiers = 7;
   */
  modifiers: string[];
  /**
   * @generated from field: scalar text = 8;
   */
  text: string;
  /**
   * @generated from field: scalar keys = 9;
   */
  keys: string;
  /**
   * @generated from field: scalar scroll_dx = 10;
   */
  scrollDx: number;
  /**
   * @generated from field: scalar scroll_dy = 11;
   */
  scrollDy: number;
  /**
   * @generated from field: scalar wait_ms = 12;
   */
  waitMs: number;
  /**
   * @generated from field: scalar app = 13;
   */
  app: string;
  /**
   * @generated from field: scalar ref = 14;
   */
  ref: string;
  /**
   * @generated from field: scalar confirm = 15;
   */
  confirm: boolean;
  /**
   * @generated from field: scalar include_menubar = 16;
   */
  includeMenubar: boolean;
  /**
   * @generated from field: scalar window_id = 17;
   */
  windowId: number;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerVisualHint visual_hint = 18;
   */
  visualHint?: ComputerVisualHint;
  /**
   * @generated from field: scalar expected_window_width_points = 19;
   */
  expectedWindowWidthPoints: number;
  /**
   * @generated from field: scalar expected_window_height_points = 20;
   */
  expectedWindowHeightPoints: number;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerPoint via_points = 21;
   */
  viaPoints: ComputerPoint[];
  /**
   * @generated from field: scalar hold_ms = 22;
   */
  holdMs: number;
  /**
   * @generated from field: scalar file_path = 23;
   */
  filePath: string;
  /**
   * @generated from field: repeated scalar menu_path = 24;
   */
  menuPath: string[];
};

/**
 * Describes the message exa.computer_payload_pb.ComputerAction.
 * Use `create(ComputerActionSchema)` to create a new message.
 */
export const ComputerActionSchema: GenMessage<ComputerAction> =
  messageDesc<ComputerAction>(file_computer_payload, 4);

/**
 * @generated from message exa.computer_payload_pb.ComputerPoint
 */
export type ComputerPoint = Message<'exa.computer_payload_pb.ComputerPoint'> & {
  /**
   * @generated from field: scalar x_points = 1;
   */
  xPoints: number;
  /**
   * @generated from field: scalar y_points = 2;
   */
  yPoints: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerPoint.
 * Use `create(ComputerPointSchema)` to create a new message.
 */
export const ComputerPointSchema: GenMessage<ComputerPoint> =
  messageDesc<ComputerPoint>(file_computer_payload, 5);

/**
 * @generated from message exa.computer_payload_pb.ComputerVisualHint
 */
export type ComputerVisualHint = Message<'exa.computer_payload_pb.ComputerVisualHint'> & {
  /**
   * @generated from field: scalar u = 1;
   */
  u: number;
  /**
   * @generated from field: scalar v = 2;
   */
  v: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerVisualHint.
 * Use `create(ComputerVisualHintSchema)` to create a new message.
 */
export const ComputerVisualHintSchema: GenMessage<ComputerVisualHint> =
  messageDesc<ComputerVisualHint>(file_computer_payload, 6);

/**
 * @generated from message exa.computer_payload_pb.ComputerRequest
 */
export type ComputerRequest = Message<'exa.computer_payload_pb.ComputerRequest'> & {
  /**
   * @generated from field: scalar lease_generation = 1;
   */
  leaseGeneration: bigint;
  /**
   * @generated from field: scalar expected_display_id = 2;
   */
  expectedDisplayId: number;
  /**
   * @generated from field: scalar expected_width_points = 3;
   */
  expectedWidthPoints: number;
  /**
   * @generated from field: scalar expected_height_points = 4;
   */
  expectedHeightPoints: number;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerAction actions = 5;
   */
  actions: ComputerAction[];
  /**
   * @generated from field: scalar capture_after = 6;
   */
  captureAfter: boolean;
  /**
   * @generated from field: scalar settle_ms = 7;
   */
  settleMs: number;
  /**
   * @generated from field: scalar max_screenshot_long_edge_px = 8;
   */
  maxScreenshotLongEdgePx: number;
  /**
   * @generated from field: scalar read_only = 9;
   */
  readOnly: boolean;
  /**
   * @generated from field: repeated scalar allowed_bundle_ids = 10;
   */
  allowedBundleIds: string[];
  /**
   * @generated from field: exa.computer_payload_pb.ComputerUrlPolicy url_policy = 11;
   */
  urlPolicy?: ComputerUrlPolicy;
  /**
   * @generated from field: scalar foreground = 12;
   */
  foreground: boolean;
  /**
   * @generated from field: scalar ax_snapshot_after = 13;
   */
  axSnapshotAfter: boolean;
  /**
   * @generated from field: scalar actor_label = 14;
   */
  actorLabel: string;
  /**
   * @generated from field: repeated scalar locked_bundle_ids = 15;
   */
  lockedBundleIds: string[];
  /**
   * @generated from field: scalar script = 16;
   */
  script: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerParkedOp parked_op = 17;
   */
  parkedOp?: ComputerParkedOp;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerApprovalRequest require_approval = 18;
   */
  requireApproval?: ComputerApprovalRequest;
  /**
   * @generated from field: scalar confirmation_supported = 19;
   */
  confirmationSupported: boolean;
  /**
   * @generated from field: repeated scalar always_admitted_bundle_ids = 20;
   */
  alwaysAdmittedBundleIds: string[];
  /**
   * @generated from field: scalar ax_base_snapshot_id = 21;
   */
  axBaseSnapshotId: string;
  /**
   * @generated from field: repeated scalar foreground_always_bundle_ids = 22;
   */
  foregroundAlwaysBundleIds: string[];
  /**
   * @generated from field: repeated scalar resolve_apps = 23;
   */
  resolveApps: string[];
  /**
   * @generated from field: scalar hard_confirmation_only = 24;
   */
  hardConfirmationOnly: boolean;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerAxBaseline ax_base_snapshots = 25;
   */
  axBaseSnapshots: ComputerAxBaseline[];
};

/**
 * Describes the message exa.computer_payload_pb.ComputerRequest.
 * Use `create(ComputerRequestSchema)` to create a new message.
 */
export const ComputerRequestSchema: GenMessage<ComputerRequest> =
  messageDesc<ComputerRequest>(file_computer_payload, 7);

/**
 * @generated from message exa.computer_payload_pb.ComputerAxBaseline
 */
export type ComputerAxBaseline = Message<'exa.computer_payload_pb.ComputerAxBaseline'> & {
  /**
   * @generated from field: scalar bundle_id = 1;
   */
  bundleId: string;
  /**
   * @generated from field: scalar window_id = 2;
   */
  windowId: number;
  /**
   * @generated from field: scalar snapshot_id = 3;
   */
  snapshotId: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerAxBaseline.
 * Use `create(ComputerAxBaselineSchema)` to create a new message.
 */
export const ComputerAxBaselineSchema: GenMessage<ComputerAxBaseline> =
  messageDesc<ComputerAxBaseline>(file_computer_payload, 8);

/**
 * @generated from message exa.computer_payload_pb.ComputerParkedOp
 */
export type ComputerParkedOp = Message<'exa.computer_payload_pb.ComputerParkedOp'> & {
  /**
   * @generated from field: scalar nonce = 1;
   */
  nonce: Uint8Array;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerParkedOp.Disposition disposition = 2;
   */
  disposition: ComputerParkedOp_Disposition;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerParkedOp.
 * Use `create(ComputerParkedOpSchema)` to create a new message.
 */
export const ComputerParkedOpSchema: GenMessage<ComputerParkedOp> =
  messageDesc<ComputerParkedOp>(file_computer_payload, 9);

/**
 * @generated from enum exa.computer_payload_pb.ComputerParkedOp.Disposition
 */
export enum ComputerParkedOp_Disposition {
  /**
   * @generated from enum value: DISPOSITION_UNSPECIFIED = 0;
   */
  DISPOSITION_UNSPECIFIED = 0,
  /**
   * @generated from enum value: EXECUTE = 1;
   */
  EXECUTE = 1,
  /**
   * @generated from enum value: DISCARD = 2;
   */
  DISCARD = 2,
  /**
   * @generated from enum value: DECLINED = 3;
   */
  DECLINED = 3,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerParkedOp.Disposition.
 */
export const ComputerParkedOp_DispositionSchema: GenEnum<ComputerParkedOp_Disposition> =
  enumDesc<ComputerParkedOp_Disposition>(file_computer_payload, 9, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerApprovalRequest
 */
export type ComputerApprovalRequest = Message<'exa.computer_payload_pb.ComputerApprovalRequest'> & {
  /**
   * @generated from field: scalar category = 1;
   */
  category: string;
  /**
   * @generated from field: scalar summary = 2;
   */
  summary: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerApprovalRequest.
 * Use `create(ComputerApprovalRequestSchema)` to create a new message.
 */
export const ComputerApprovalRequestSchema: GenMessage<ComputerApprovalRequest> =
  messageDesc<ComputerApprovalRequest>(file_computer_payload, 10);

/**
 * @generated from message exa.computer_payload_pb.ComputerRect
 */
export type ComputerRect = Message<'exa.computer_payload_pb.ComputerRect'> & {
  /**
   * @generated from field: scalar x_points = 1;
   */
  xPoints: number;
  /**
   * @generated from field: scalar y_points = 2;
   */
  yPoints: number;
  /**
   * @generated from field: scalar width_points = 3;
   */
  widthPoints: number;
  /**
   * @generated from field: scalar height_points = 4;
   */
  heightPoints: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerRect.
 * Use `create(ComputerRectSchema)` to create a new message.
 */
export const ComputerRectSchema: GenMessage<ComputerRect> =
  messageDesc<ComputerRect>(file_computer_payload, 11);

/**
 * @generated from message exa.computer_payload_pb.ComputerUrlPolicy
 */
export type ComputerUrlPolicy = Message<'exa.computer_payload_pb.ComputerUrlPolicy'> & {
  /**
   * @generated from field: scalar enforce = 1;
   */
  enforce: boolean;
  /**
   * @generated from field: scalar epoch = 6;
   */
  epoch: bigint;
  /**
   * @generated from field: repeated scalar policy_blocked_domains = 7;
   */
  policyBlockedDomains: string[];
};

/**
 * Describes the message exa.computer_payload_pb.ComputerUrlPolicy.
 * Use `create(ComputerUrlPolicySchema)` to create a new message.
 */
export const ComputerUrlPolicySchema: GenMessage<ComputerUrlPolicy> =
  messageDesc<ComputerUrlPolicy>(file_computer_payload, 12);

/**
 * @generated from message exa.computer_payload_pb.ComputerBrowserPage
 */
export type ComputerBrowserPage = Message<'exa.computer_payload_pb.ComputerBrowserPage'> & {
  /**
   * @generated from field: scalar bundle_id = 1;
   */
  bundleId: string;
  /**
   * @generated from field: scalar host = 2;
   */
  host: string;
  /**
   * @generated from field: scalar url = 3;
   */
  url: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerPageVerdict verdict = 4;
   */
  verdict: ComputerPageVerdict;
  /**
   * @generated from field: scalar redacted = 5;
   */
  redacted: boolean;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerBrowserPage.
 * Use `create(ComputerBrowserPageSchema)` to create a new message.
 */
export const ComputerBrowserPageSchema: GenMessage<ComputerBrowserPage> =
  messageDesc<ComputerBrowserPage>(file_computer_payload, 13);

/**
 * @generated from message exa.computer_payload_pb.ComputerActionResult
 */
export type ComputerActionResult = Message<'exa.computer_payload_pb.ComputerActionResult'> & {
  /**
   * @generated from field: scalar index = 1;
   */
  index: number;
  /**
   * @generated from field: scalar ok = 2;
   */
  ok: boolean;
  /**
   * @generated from field: scalar error_code = 3;
   */
  errorCode: string;
  /**
   * @generated from field: scalar error = 4;
   */
  error: string;
  /**
   * @generated from field: scalar resolved_bundle_id = 5;
   */
  resolvedBundleId: string;
  /**
   * @generated from field: scalar blocked_host = 6;
   */
  blockedHost: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerRect target_bounds = 7;
   */
  targetBounds?: ComputerRect;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerUnsupported unsupported = 8;
   */
  unsupported?: ComputerUnsupported;
  /**
   * @generated from field: scalar bg_ambiguous = 9;
   */
  bgAmbiguous: boolean;
  /**
   * @generated from field: scalar repeat_suppressed = 10;
   */
  repeatSuppressed: boolean;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerActionResult.
 * Use `create(ComputerActionResultSchema)` to create a new message.
 */
export const ComputerActionResultSchema: GenMessage<ComputerActionResult> =
  messageDesc<ComputerActionResult>(file_computer_payload, 14);

/**
 * @generated from message exa.computer_payload_pb.ComputerUnsupported
 */
export type ComputerUnsupported = Message<'exa.computer_payload_pb.ComputerUnsupported'> & {
  /**
   * @generated from field: exa.computer_payload_pb.ComputerUnsupported.Reason reason = 1;
   */
  reason: ComputerUnsupported_Reason;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerUnsupported.Fallback fallback = 2;
   */
  fallback: ComputerUnsupported_Fallback;
  /**
   * @generated from field: scalar code = 3;
   */
  code: string;
  /**
   * @generated from field: scalar ref = 4;
   */
  ref: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerUnsupported.
 * Use `create(ComputerUnsupportedSchema)` to create a new message.
 */
export const ComputerUnsupportedSchema: GenMessage<ComputerUnsupported> =
  messageDesc<ComputerUnsupported>(file_computer_payload, 15);

/**
 * @generated from enum exa.computer_payload_pb.ComputerUnsupported.Reason
 */
export enum ComputerUnsupported_Reason {
  /**
   * @generated from enum value: REASON_UNSPECIFIED = 0;
   */
  REASON_UNSPECIFIED = 0,
  /**
   * @generated from enum value: NO_AX_ACTION = 1;
   */
  NO_AX_ACTION = 1,
  /**
   * @generated from enum value: SHOW_MENU_ONLY = 2;
   */
  SHOW_MENU_ONLY = 2,
  /**
   * @generated from enum value: SELECTION_IGNORED = 3;
   */
  SELECTION_IGNORED = 3,
  /**
   * @generated from enum value: CONFIRM_UNSUPPORTED = 4;
   */
  CONFIRM_UNSUPPORTED = 4,
  /**
   * @generated from enum value: BRIDGE_UNAVAILABLE = 5;
   */
  BRIDGE_UNAVAILABLE = 5,
  /**
   * @generated from enum value: OS_UNTESTED = 6;
   */
  OS_UNTESTED = 6,
  /**
   * @generated from enum value: BRIDGE_DEGRADED = 7;
   */
  BRIDGE_DEGRADED = 7,
  /**
   * @generated from enum value: NON_STANDARD_WINDOW = 8;
   */
  NON_STANDARD_WINDOW = 8,
  /**
   * @generated from enum value: WINDOW_UNIDENTIFIED = 9;
   */
  WINDOW_UNIDENTIFIED = 9,
  /**
   * @generated from enum value: TARGET_COVERED = 10;
   */
  TARGET_COVERED = 10,
  /**
   * @generated from enum value: APP_FRONTMOST = 11;
   */
  APP_FRONTMOST = 11,
  /**
   * @generated from enum value: USER_IDLE = 12;
   */
  USER_IDLE = 12,
  /**
   * @generated from enum value: NOT_FOCUSED = 13;
   */
  NOT_FOCUSED = 13,
  /**
   * @generated from enum value: SECURE_FIELD = 14;
   */
  SECURE_FIELD = 14,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerUnsupported.Reason.
 */
export const ComputerUnsupported_ReasonSchema: GenEnum<ComputerUnsupported_Reason> =
  enumDesc<ComputerUnsupported_Reason>(file_computer_payload, 15, 0);

/**
 * @generated from enum exa.computer_payload_pb.ComputerUnsupported.Fallback
 */
export enum ComputerUnsupported_Fallback {
  /**
   * @generated from enum value: FALLBACK_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: FALLBACK_NONE = 1;
   */
  NONE = 1,
  /**
   * @generated from enum value: FALLBACK_RESNAPSHOT = 2;
   */
  RESNAPSHOT = 2,
  /**
   * @generated from enum value: FALLBACK_ALTERNATIVE = 3;
   */
  ALTERNATIVE = 3,
  /**
   * @generated from enum value: FALLBACK_FOREGROUND_STEP = 4;
   */
  FOREGROUND_STEP = 4,
  /**
   * @generated from enum value: FALLBACK_ASK_USER = 5;
   */
  ASK_USER = 5,
  /**
   * @generated from enum value: FALLBACK_WAIT_FOR_USER = 6;
   */
  WAIT_FOR_USER = 6,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerUnsupported.Fallback.
 */
export const ComputerUnsupported_FallbackSchema: GenEnum<ComputerUnsupported_Fallback> =
  enumDesc<ComputerUnsupported_Fallback>(file_computer_payload, 15, 1);

/**
 * @generated from message exa.computer_payload_pb.ComputerResult
 */
export type ComputerResult = Message<'exa.computer_payload_pb.ComputerResult'> & {
  /**
   * @generated from field: scalar ok = 1;
   */
  ok: boolean;
  /**
   * @generated from field: scalar error_code = 2;
   */
  errorCode: string;
  /**
   * @generated from field: scalar error = 3;
   */
  error: string;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerActionResult results = 4;
   */
  results: ComputerActionResult[];
  /**
   * @generated from field: scalar completed_actions = 5;
   */
  completedActions: number;
  /**
   * @generated from field: scalar screenshot_width_px = 6;
   */
  screenshotWidthPx: number;
  /**
   * @generated from field: scalar screenshot_height_px = 7;
   */
  screenshotHeightPx: number;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerGeometry geometry = 8;
   */
  geometry?: ComputerGeometry;
  /**
   * @generated from field: scalar focused_app_name = 9;
   */
  focusedAppName: string;
  /**
   * @generated from field: scalar focused_bundle_id = 10;
   */
  focusedBundleId: string;
  /**
   * @generated from field: scalar focused_pid = 11;
   */
  focusedPid: number;
  /**
   * @generated from field: scalar focused_window_title = 12;
   */
  focusedWindowTitle: string;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerBrowserPage browser_pages = 13;
   */
  browserPages: ComputerBrowserPage[];
  /**
   * @generated from field: scalar ax_snapshot_text = 14;
   */
  axSnapshotText: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerWindowGeometry window_geometry = 15;
   */
  windowGeometry?: ComputerWindowGeometry;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerCompletedOp completed_ops = 16;
   */
  completedOps: ComputerCompletedOp[];
  /**
   * @generated from field: scalar total_completed_ops = 17;
   */
  totalCompletedOps: number;
  /**
   * @generated from field: scalar script_value_json = 18;
   */
  scriptValueJson: string;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerNamedScreenshot extra_screenshots = 19;
   */
  extraScreenshots: ComputerNamedScreenshot[];
  /**
   * @generated from field: scalar mutating_ops_count = 20;
   */
  mutatingOpsCount: number;
  /**
   * @generated from field: scalar read_ops_count = 21;
   */
  readOpsCount: number;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerConfirmation confirmation = 22;
   */
  confirmation?: ComputerConfirmation;
  /**
   * @generated from field: scalar ax_snapshot_id = 23;
   */
  axSnapshotId: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerAxDiff ax_diff = 24;
   */
  axDiff?: ComputerAxDiff;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerUnsupported unsupported = 25;
   */
  unsupported?: ComputerUnsupported;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerResolvedApp resolved_apps = 26;
   */
  resolvedApps: ComputerResolvedApp[];
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerRunningAppCandidate running_app_candidates = 27;
   */
  runningAppCandidates: ComputerRunningAppCandidate[];
  /**
   * @generated from field: exa.computer_payload_pb.ComputerFailedOp failed_op = 29;
   */
  failedOp?: ComputerFailedOp;
  /**
   * @generated from field: scalar ax_snapshot_bundle_id = 30;
   */
  axSnapshotBundleId: string;
  /**
   * @generated from field: scalar ax_snapshot_window_id = 31;
   */
  axSnapshotWindowId: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerResult.
 * Use `create(ComputerResultSchema)` to create a new message.
 */
export const ComputerResultSchema: GenMessage<ComputerResult> =
  messageDesc<ComputerResult>(file_computer_payload, 16);

/**
 * @generated from message exa.computer_payload_pb.ComputerFailedOp
 */
export type ComputerFailedOp = Message<'exa.computer_payload_pb.ComputerFailedOp'> & {
  /**
   * @generated from field: scalar seq = 1;
   */
  seq: number;
  /**
   * @generated from field: scalar method = 2;
   */
  method: string;
  /**
   * @generated from field: scalar app = 3;
   */
  app: string;
  /**
   * @generated from field: scalar target = 4;
   */
  target: string;
  /**
   * @generated from field: scalar error_code = 5;
   */
  errorCode: string;
  /**
   * @generated from field: scalar message = 6;
   */
  message: string;
  /**
   * @generated from field: scalar line = 7;
   */
  line: number;
  /**
   * @generated from field: repeated scalar attempted_routes = 8;
   */
  attemptedRoutes: string[];
};

/**
 * Describes the message exa.computer_payload_pb.ComputerFailedOp.
 * Use `create(ComputerFailedOpSchema)` to create a new message.
 */
export const ComputerFailedOpSchema: GenMessage<ComputerFailedOp> =
  messageDesc<ComputerFailedOp>(file_computer_payload, 17);

/**
 * @generated from message exa.computer_payload_pb.ComputerResolvedApp
 */
export type ComputerResolvedApp = Message<'exa.computer_payload_pb.ComputerResolvedApp'> & {
  /**
   * @generated from field: scalar query = 1;
   */
  query: string;
  /**
   * @generated from field: exa.computer_payload_pb.ComputerResolvedApp.Status status = 2;
   */
  status: ComputerResolvedApp_Status;
  /**
   * @generated from field: scalar bundle_id = 3;
   */
  bundleId: string;
  /**
   * @generated from field: scalar app_name = 4;
   */
  appName: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerResolvedApp.
 * Use `create(ComputerResolvedAppSchema)` to create a new message.
 */
export const ComputerResolvedAppSchema: GenMessage<ComputerResolvedApp> =
  messageDesc<ComputerResolvedApp>(file_computer_payload, 18);

/**
 * @generated from enum exa.computer_payload_pb.ComputerResolvedApp.Status
 */
export enum ComputerResolvedApp_Status {
  /**
   * @generated from enum value: STATUS_UNSPECIFIED = 0;
   */
  STATUS_UNSPECIFIED = 0,
  /**
   * @generated from enum value: FOUND = 1;
   */
  FOUND = 1,
  /**
   * @generated from enum value: NOT_FOUND = 2;
   */
  NOT_FOUND = 2,
  /**
   * @generated from enum value: DENIED = 3;
   */
  DENIED = 3,
  /**
   * @generated from enum value: BLOCKED_BY_USER = 4;
   */
  BLOCKED_BY_USER = 4,
  /**
   * @generated from enum value: HOSTED_BY_DENIED = 5;
   */
  HOSTED_BY_DENIED = 5,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerResolvedApp.Status.
 */
export const ComputerResolvedApp_StatusSchema: GenEnum<ComputerResolvedApp_Status> =
  enumDesc<ComputerResolvedApp_Status>(file_computer_payload, 18, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerRunningAppCandidate
 */
export type ComputerRunningAppCandidate = Message<'exa.computer_payload_pb.ComputerRunningAppCandidate'> & {
  /**
   * @generated from field: scalar bundle_id = 1;
   */
  bundleId: string;
  /**
   * @generated from field: scalar app_name = 2;
   */
  appName: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerRunningAppCandidate.
 * Use `create(ComputerRunningAppCandidateSchema)` to create a new message.
 */
export const ComputerRunningAppCandidateSchema: GenMessage<ComputerRunningAppCandidate> =
  messageDesc<ComputerRunningAppCandidate>(file_computer_payload, 19);

/**
 * @generated from message exa.computer_payload_pb.ComputerAxDiff
 */
export type ComputerAxDiff = Message<'exa.computer_payload_pb.ComputerAxDiff'> & {
  /**
   * @generated from field: scalar base_snapshot_id = 1;
   */
  baseSnapshotId: string;
  /**
   * @generated from field: repeated exa.computer_payload_pb.ComputerAxDiffOp ops = 2;
   */
  ops: ComputerAxDiffOp[];
  /**
   * @generated from field: scalar truncated = 3;
   */
  truncated: boolean;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerAxDiff.
 * Use `create(ComputerAxDiffSchema)` to create a new message.
 */
export const ComputerAxDiffSchema: GenMessage<ComputerAxDiff> =
  messageDesc<ComputerAxDiff>(file_computer_payload, 20);

/**
 * @generated from message exa.computer_payload_pb.ComputerAxDiffOp
 */
export type ComputerAxDiffOp = Message<'exa.computer_payload_pb.ComputerAxDiffOp'> & {
  /**
   * @generated from field: exa.computer_payload_pb.ComputerAxDiffOp.Kind kind = 1;
   */
  kind: ComputerAxDiffOp_Kind;
  /**
   * @generated from field: scalar ref = 2;
   */
  ref: string;
  /**
   * @generated from field: scalar line = 3;
   */
  line: string;
  /**
   * @generated from field: scalar parent_ref = 4;
   */
  parentRef: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerAxDiffOp.
 * Use `create(ComputerAxDiffOpSchema)` to create a new message.
 */
export const ComputerAxDiffOpSchema: GenMessage<ComputerAxDiffOp> =
  messageDesc<ComputerAxDiffOp>(file_computer_payload, 21);

/**
 * @generated from enum exa.computer_payload_pb.ComputerAxDiffOp.Kind
 */
export enum ComputerAxDiffOp_Kind {
  /**
   * @generated from enum value: KIND_UNSPECIFIED = 0;
   */
  KIND_UNSPECIFIED = 0,
  /**
   * @generated from enum value: ADD = 1;
   */
  ADD = 1,
  /**
   * @generated from enum value: CHANGE = 2;
   */
  CHANGE = 2,
  /**
   * @generated from enum value: REMOVE = 3;
   */
  REMOVE = 3,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerAxDiffOp.Kind.
 */
export const ComputerAxDiffOp_KindSchema: GenEnum<ComputerAxDiffOp_Kind> =
  enumDesc<ComputerAxDiffOp_Kind>(file_computer_payload, 21, 0);

/**
 * @generated from message exa.computer_payload_pb.ComputerConfirmation
 */
export type ComputerConfirmation = Message<'exa.computer_payload_pb.ComputerConfirmation'> & {
  /**
   * @generated from field: scalar nonce = 1;
   */
  nonce: Uint8Array;
  /**
   * @generated from field: scalar source = 2;
   */
  source: string;
  /**
   * @generated from field: scalar rule_id = 3;
   */
  ruleId: string;
  /**
   * @generated from field: scalar category = 4;
   */
  category: string;
  /**
   * @generated from field: scalar bundle_id = 5;
   */
  bundleId: string;
  /**
   * @generated from field: scalar app_name = 6;
   */
  appName: string;
  /**
   * @generated from field: scalar window_id = 7;
   */
  windowId: number;
  /**
   * @generated from field: scalar window_title = 8;
   */
  windowTitle: string;
  /**
   * @generated from field: scalar role = 9;
   */
  role: string;
  /**
   * @generated from field: scalar subrole = 10;
   */
  subrole: string;
  /**
   * @generated from field: scalar identifier = 11;
   */
  identifier: string;
  /**
   * @generated from field: scalar label = 12;
   */
  label: string;
  /**
   * @generated from field: scalar method = 13;
   */
  method: string;
  /**
   * @generated from field: scalar payload_summary = 14;
   */
  payloadSummary: string;
  /**
   * @generated from field: scalar recipient_summary = 15;
   */
  recipientSummary: string;
  /**
   * @generated from field: scalar host_summary = 16;
   */
  hostSummary: string;
  /**
   * @generated from field: scalar secure_field = 17;
   */
  secureField: boolean;
  /**
   * @generated from field: scalar batch_count = 18;
   */
  batchCount: number;
  /**
   * @generated from field: scalar expires_unix_ms = 23;
   */
  expiresUnixMs: bigint;
  /**
   * @generated from field: scalar display_id = 24;
   */
  displayId: string;
  /**
   * @generated from field: scalar can_approve = 25;
   */
  canApprove: boolean;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerConfirmation.
 * Use `create(ComputerConfirmationSchema)` to create a new message.
 */
export const ComputerConfirmationSchema: GenMessage<ComputerConfirmation> =
  messageDesc<ComputerConfirmation>(file_computer_payload, 22);

/**
 * @generated from message exa.computer_payload_pb.ComputerCompletedOp
 */
export type ComputerCompletedOp = Message<'exa.computer_payload_pb.ComputerCompletedOp'> & {
  /**
   * @generated from field: scalar seq = 1;
   */
  seq: number;
  /**
   * @generated from field: scalar method = 2;
   */
  method: string;
  /**
   * @generated from field: scalar app = 3;
   */
  app: string;
  /**
   * @generated from field: scalar target = 4;
   */
  target: string;
  /**
   * @generated from field: scalar status = 5;
   */
  status: string;
  /**
   * @generated from field: scalar bg_ambiguous = 6;
   */
  bgAmbiguous: boolean;
  /**
   * @generated from field: scalar repeat_suppressed = 7;
   */
  repeatSuppressed: boolean;
  /**
   * @generated from field: scalar via = 11;
   */
  via: string;
  /**
   * @generated from field: scalar outcome = 12;
   */
  outcome: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerCompletedOp.
 * Use `create(ComputerCompletedOpSchema)` to create a new message.
 */
export const ComputerCompletedOpSchema: GenMessage<ComputerCompletedOp> =
  messageDesc<ComputerCompletedOp>(file_computer_payload, 23);

/**
 * @generated from message exa.computer_payload_pb.ComputerNamedScreenshot
 */
export type ComputerNamedScreenshot = Message<'exa.computer_payload_pb.ComputerNamedScreenshot'> & {
  /**
   * @generated from field: scalar name = 1;
   */
  name: string;
  /**
   * @generated from field: scalar blob_index = 2;
   */
  blobIndex: number;
  /**
   * @generated from field: scalar width_px = 3;
   */
  widthPx: number;
  /**
   * @generated from field: scalar height_px = 4;
   */
  heightPx: number;
  /**
   * @generated from field: scalar app_id = 5;
   */
  appId: string;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerNamedScreenshot.
 * Use `create(ComputerNamedScreenshotSchema)` to create a new message.
 */
export const ComputerNamedScreenshotSchema: GenMessage<ComputerNamedScreenshot> =
  messageDesc<ComputerNamedScreenshot>(file_computer_payload, 24);

/**
 * @generated from message exa.computer_payload_pb.ComputerWindowGeometry
 */
export type ComputerWindowGeometry = Message<'exa.computer_payload_pb.ComputerWindowGeometry'> & {
  /**
   * @generated from field: scalar window_id = 1;
   */
  windowId: number;
  /**
   * @generated from field: scalar bundle_id = 2;
   */
  bundleId: string;
  /**
   * @generated from field: scalar width_points = 3;
   */
  widthPoints: number;
  /**
   * @generated from field: scalar height_points = 4;
   */
  heightPoints: number;
  /**
   * @generated from field: scalar scale_factor = 5;
   */
  scaleFactor: number;
};

/**
 * Describes the message exa.computer_payload_pb.ComputerWindowGeometry.
 * Use `create(ComputerWindowGeometrySchema)` to create a new message.
 */
export const ComputerWindowGeometrySchema: GenMessage<ComputerWindowGeometry> =
  messageDesc<ComputerWindowGeometry>(file_computer_payload, 25);

/**
 * @generated from enum exa.computer_payload_pb.ComputerActionType
 */
export enum ComputerActionType {
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_SCREENSHOT = 1;
   */
  SCREENSHOT = 1,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_CLICK = 2;
   */
  CLICK = 2,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_DOUBLE_CLICK = 3;
   */
  DOUBLE_CLICK = 3,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_RIGHT_CLICK = 4;
   */
  RIGHT_CLICK = 4,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_MOVE = 5;
   */
  MOVE = 5,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_DRAG = 6;
   */
  DRAG = 6,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_TYPE = 7;
   */
  TYPE = 7,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_KEY = 8;
   */
  KEY = 8,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_SCROLL = 9;
   */
  SCROLL = 9,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_WAIT = 10;
   */
  WAIT = 10,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_FOCUS_APP = 11;
   */
  FOCUS_APP = 11,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_BIND_APP = 12;
   */
  BIND_APP = 12,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_SNAPSHOT = 13;
   */
  AX_SNAPSHOT = 13,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_PRESS = 14;
   */
  AX_PRESS = 14,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_SET_VALUE = 15;
   */
  AX_SET_VALUE = 15,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_SELECT = 16;
   */
  AX_SELECT = 16,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_SCROLL = 17;
   */
  AX_SCROLL = 17,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_WINDOW_SCREENSHOT = 18;
   */
  WINDOW_SCREENSHOT = 18,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_KEY = 19;
   */
  AX_KEY = 19,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_CLICK_REF = 20;
   */
  CLICK_REF = 20,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_AX_TYPE = 21;
   */
  AX_TYPE = 21,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_TRIPLE_CLICK = 22;
   */
  TRIPLE_CLICK = 22,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_MIDDLE_CLICK = 23;
   */
  MIDDLE_CLICK = 23,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_OPEN_FILE = 24;
   */
  OPEN_FILE = 24,
  /**
   * @generated from enum value: COMPUTER_ACTION_TYPE_MENU = 25;
   */
  MENU = 25,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerActionType.
 */
export const ComputerActionTypeSchema: GenEnum<ComputerActionType> =
  enumDesc<ComputerActionType>(file_computer_payload, 0);

/**
 * @generated from enum exa.computer_payload_pb.ComputerPageVerdict
 */
export enum ComputerPageVerdict {
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_ALLOWED = 1;
   */
  ALLOWED = 1,
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_NEUTRAL = 2;
   */
  NEUTRAL = 2,
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_NEEDS_PERMISSION = 3;
   */
  NEEDS_PERMISSION = 3,
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_UNREADABLE = 5;
   */
  UNREADABLE = 5,
  /**
   * @generated from enum value: COMPUTER_PAGE_VERDICT_POLICY_BLOCKED = 6;
   */
  POLICY_BLOCKED = 6,
}

/**
 * Describes the enum exa.computer_payload_pb.ComputerPageVerdict.
 */
export const ComputerPageVerdictSchema: GenEnum<ComputerPageVerdict> =
  enumDesc<ComputerPageVerdict>(file_computer_payload, 1);
