/**
 * @fileoverview The computer action layer (Layer 2): register a computer
 * surface as the `computer` actuator. See registerComputerActuator.ts.
 * Hosts get registerComputerActuator and plain types only; the handler class
 * (its mutable state, execute()) stays inside the package.
 */
export {
    AGENT_COLOR_COUNT,
    BACKGROUND_CONFINEMENT_VERSION,
    COMPUTER_ACTUATOR_TYPE,
    COMPUTER_ACTUATOR_TYPE_VERSION,
    FOREGROUND_CONFINEMENT_VERSION,
    HANDLER_CONFINEMENT_VERSION,
    agentColorIndex,
} from './computerOps';
export {
    E1_LATCH_TTL_MS,
    OccludedFreezePolicy,
    evaluateOccludedFreezeEscalation,
} from './occludedFreezePolicy';
export type {
    ActiveDirectLatchOptions,
    OccludedBackgroundStatusInput,
    OccludedFreezeEscalationDecision,
    OccludedFreezeEscalationInput,
    OccludedFreezeEvaluateQuery,
    OccludedFreezeHealthInput,
    OccludedFreezeLatch,
} from './occludedFreezePolicy';
export { registerComputerActuator } from './registerComputerActuator';
export type {
    ComputerActuatorConfirmations,
    ComputerActuatorRegistration,
    ParkedConfirmationView,
    RegisterComputerActuatorOptions,
} from './registerComputerActuator';
export { ScriptRunner } from './scriptRunner';
export type {
    ScriptLogFields,
    ScriptOutcome,
    ScriptRpcHandler,
    ScriptRpcReply,
    ScriptRunDiagnostics,
    ScriptRunOptions,
    ScriptRunnerCodeValue,
    ScriptRunnerOptions,
} from './scriptRunner';
export {
    DEFAULT_SCRIPT_JAIL_ERROR_CODES,
    MAX_SCRIPT_JAIL_VALUE_BYTES,
    ScriptJailRunner,
} from './scriptJailRunner';
export type {
    ScriptJailFacadeConfig,
    ScriptJailHost,
    ScriptJailHostResult,
    ScriptJailPort,
    ScriptJailRunOptions,
    ScriptJailRunRequest,
    ScriptJailRunnerOptions,
} from './scriptJailRunner';
export {
    CANONICAL_ROLE_MAP,
    FOCUS_CLICK_ROLES,
    INTENT_CONTRACT_VERSION,
    INTENT_FACADE_BUNDLE,
    INTENT_RPC_METHODS,
    SELECTION_ROLES,
    createIntentFacade,
    normalizeAxRole,
    normalizeIntentModifier,
    parseAxTree,
} from './intentFacade';
export type {
    IntentApp,
    IntentDesktop,
    IntentFacadeHelpers,
    IntentFacadeInit,
    IntentModifier,
    IntentRpcMethod,
    IntentSnapshot,
    IntentSnapshotNode,
} from './intentFacade';
export {
    DARWIN_BG_KEY_ALLOWLIST,
    DARWIN_XCODE_BG_KEY_ALLOWLIST,
    WINDOWS_BG_KEY_ALLOWLIST,
    classifyIntentKeyCombo,
    hostOsFromVersion,
    isBackgroundOnlyApp,
} from './intentMediator';
