/**
 * Hub main-process actuator plumbing (actuator contract §4.1): the
 * ActuatorService transport and the `hub-main` ActuatorClient.
 */
export {
  getMainActuatorClient,
  getMainActuatorSession,
  mainActuatorClientPortChanged,
  startMainActuatorClient,
  stopMainActuatorClient,
  type MainActuatorConnection,
  type MainActuatorSession,
} from './mainClient';
export {
  CSRF_HEADER,
  nodeTransportFactory,
  type NodeTransportFactory,
  type NodeTransportFactoryOptions,
} from './nodeTransport';
export {
  ACTUATOR_STREAM_CANCEL_CHANNEL,
  ACTUATOR_STREAM_EVENT_CHANNEL,
  ACTUATOR_STREAM_START_CHANNEL,
  ACTUATOR_UNARY_CHANNEL,
  createActuatorRendererProxy,
  registerActuatorProxyIpcHandlers,
  type ActuatorRendererProxy,
  type ActuatorRendererProxyOptions,
  type ActuatorStreamEvent,
  type ActuatorUnaryResult,
} from './rendererProxy';
