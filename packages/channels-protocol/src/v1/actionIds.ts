import { CHANNELS_PLUGIN_ID } from './management/sessionConversations.js';

export const READ_CHANNEL_ANSWER_ROUTE_ACTION_ID = 'conversation/answer-route-v1';
export const READ_CHANNEL_ANSWER_ROUTE_ACTION_REF = `${CHANNELS_PLUGIN_ID}/actions/${READ_CHANNEL_ANSWER_ROUTE_ACTION_ID}` as const;

export const SEND_CHANNEL_ANSWER_ACTION_ID = 'conversation/send-answer-v1';
export const SEND_CHANNEL_ANSWER_ACTION_REF = `${CHANNELS_PLUGIN_ID}/actions/${SEND_CHANNEL_ANSWER_ACTION_ID}` as const;
