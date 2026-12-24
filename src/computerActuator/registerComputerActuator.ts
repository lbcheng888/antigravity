/**
 * @fileoverview The computer action layer's (Layer 2) entry point for a
 * surface: registers it as the `computer` actuator on an ActuatorClient
 * (Layer 1) and serves each request through its Layer 3 driver. The host sees
 * only plain types: no computerpb or actuator_pb.
 */
import { ActuatorStatus } from '../proto/actuator_pb';
import { ComputerActuatorHandler } from './computerActuatorHandler';
import type { ComputerSurfaceDriver } from './driver';
import type { OccludedFreezePolicy } from './occludedFreezePolicy';
import type {
    ParkedConfirmChoice,
    ParkedConfirmReceipt,
    ParkedRecordResult,
} from './parkedOps';

export interface ParkedConfirmationView {
    displayId: string;
    receipt: ParkedConfirmReceipt;
    canApprove: boolean;
    expiresAtMs: number;
}

export interface ComputerActuatorConfirmations {
    get(displayId: string, viewer: number): ParkedConfirmationView | undefined;
    record(
        displayId: string,
        choice: ParkedConfirmChoice,
        viewer: number,
    ): ParkedRecordResult;
}

export interface ComputerActuatorRegistration {
    readonly actuatorId: string;
    stop(detail?: string): Promise<void>;
    resume(): Promise<void>;
    stopAgent(actorId: string): void;
    takeOverAgent(actorId: string): void;
    pauseAgent(actorId: string): void;
    resumeAgent(actorId: string): Promise<void>;
    reportHealth(health: {
        healthy: boolean;
        reason?: string;
        detail?: string;
    }): Promise<void>;
    refreshHello(): Promise<void>;
    onAppPoliciesChanged(): void;
    onScreenLocked(): void;
    hasForegroundControl(): boolean;
    releaseForeground(actorId?: string): Promise<boolean>;
    setEnabled(on: boolean): Promise<void>;
    state(): unknown;
    readonly confirmations: ComputerActuatorConfirmations;
    dispose(): Promise<void>;
}

export interface RegisterComputerActuatorOptions {
    client: Parameters<ComputerActuatorHandler['register']>[0];
    driver: ComputerSurfaceDriver;
    occludedFreezePolicy?: OccludedFreezePolicy;
    onState?: unknown;
    onStreamLost?: unknown;
    onRunSettled?: unknown;
    onAgentActivity?: unknown;
    initialHealth?: unknown;
    maxConfinementVersion?: number;
    script?: unknown;
    scriptTimeoutMs?: number;
    confirmation?: unknown;
    appPolicy?: unknown;
    axDiff?: unknown;
    isFgStageHeld?: unknown;
    isFgStageHeldForRoot?: unknown;
    isFgStageActiveForBundle?: unknown;
    fgStageSticky?: unknown;
    onBrowserDenied?: unknown;
    onRootTurnIdle?: unknown;
    refreshIntervalMs?: number;
    log?: (msg: string) => void;
}

/**
 * Registers the surface as the `computer` actuator on `o.client`. The Hello
 * advertises the surface's main display, permissions and min(surface, layer)
 * app-confinement level; real user input the surface reports pauses the
 * actuator (USER_TAKEOVER) until {@link ComputerActuatorRegistration.resume}.
 */
export function registerComputerActuator(
    o: RegisterComputerActuatorOptions,
): ComputerActuatorRegistration {
    const handler = new ComputerActuatorHandler({
        driver: o.driver,
        occludedFreezePolicy: o.occludedFreezePolicy,
        onState: o.onState,
        onStreamLost: o.onStreamLost,
        onRunSettled: o.onRunSettled,
        onAgentActivity: o.onAgentActivity,
        initialHealth: o.initialHealth,
        maxConfinementVersion: o.maxConfinementVersion,
        script: o.script,
        scriptTimeoutMs: o.scriptTimeoutMs,
        ...(o.confirmation ? { confirmation: o.confirmation } : {}),
        ...(o.appPolicy ? { appPolicy: o.appPolicy } : {}),
        ...(o.axDiff ? { axDiff: o.axDiff } : {}),
        ...(o.isFgStageHeld ? { isFgStageHeld: o.isFgStageHeld } : {}),
        ...(o.isFgStageHeldForRoot
            ? { isFgStageHeldForRoot: o.isFgStageHeldForRoot }
            : {}),
        ...(o.isFgStageActiveForBundle
            ? { isFgStageActiveForBundle: o.isFgStageActiveForBundle }
            : {}),
        ...(o.fgStageSticky ? { fgStageSticky: o.fgStageSticky } : {}),
        ...(o.onBrowserDenied ? { onBrowserDenied: o.onBrowserDenied } : {}),
        ...(o.onRootTurnIdle ? { onRootTurnIdle: o.onRootTurnIdle } : {}),
        log: o.log,
    } as ConstructorParameters<typeof ComputerActuatorHandler>[0]);
    handler.register(o.client);
    const intervalMs = o.refreshIntervalMs ?? 5000;
    let timer: ReturnType<typeof setInterval> | undefined =
        intervalMs > 0
            ? setInterval(() => void handler.refreshHello(), intervalMs)
            : undefined;
    return {
        actuatorId: handler.actuatorId,
        stop: (detail = 'user Stop') =>
            handler.userStop(ActuatorStatus.USER_STOP, detail),
        resume: () => handler.userResume(),
        stopAgent: (actorId: string) => {
            handler.stopAgent(actorId);
        },
        takeOverAgent: (actorId: string) => {
            handler.takeOverAgent(actorId);
        },
        pauseAgent: (actorId: string) => {
            handler.pauseAgent(actorId);
        },
        resumeAgent: (actorId: string) => handler.resumeAgent(actorId),
        reportHealth: (health) => handler.reportHealth(health),
        refreshHello: () => handler.refreshHello(),
        onAppPoliciesChanged: () => handler.onAppPoliciesChanged(),
        onScreenLocked: () => handler.onScreenLocked(),
        hasForegroundControl: () => handler.hasForegroundControl(),
        releaseForeground: (actorId?: string) => handler.releaseForeground(actorId),
        setEnabled: (on: boolean) => handler.setEnabled(on),
        state: () => handler.state(),
        confirmations: {
            get: (displayId: string, viewer: number) => {
                const op = handler.parked.noteShown(displayId, viewer);
                return op ? parkedView(op) : undefined;
            },
            record: (displayId: string, choice: ParkedConfirmChoice, viewer: number) =>
                handler.parked.record(displayId, choice, viewer),
        },
        dispose: async () => {
            if (timer !== undefined) {
                clearInterval(timer);
                timer = undefined;
            }
            await handler.dispose();
        },
    };
}

function parkedView(op: {
    displayId: string;
    receipt: ParkedConfirmReceipt;
    canApprove: boolean;
    expiresAtMs: number;
}): ParkedConfirmationView {
    return {
        displayId: op.displayId,
        receipt: { ...op.receipt },
        canApprove: op.canApprove,
        expiresAtMs: op.expiresAtMs,
    };
}
