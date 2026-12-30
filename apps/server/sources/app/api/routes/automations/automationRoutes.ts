import { type Fastify } from "../../types";
import { createServerFeatureGatedRouteApp } from "@/app/features/catalog/serverFeatureGate";

import { registerAutomationActionIndexRoutes } from './registerAutomationActionIndexRoutes';
import { registerAutomationEventRoutes } from "./registerAutomationEventRoutes";
import { registerAutomationV3Routes } from "./registerAutomationV3Routes";
import { registerAutomationConversationRoutes } from "./registerAutomationConversationRoutes";
import { registerWorkflowRunStorageRoutes } from "./registerWorkflowRunStorageRoutes";
import { registerAutomationActionRoutes, registerAutomationSessionSendSelectionRoute } from './registerAutomationActionRoutes';
import { registerHomeMonitorRoutes } from './registerHomeMonitorRoutes';
import { registerHostedDataViewRoutes } from './registerHostedDataViewRoutes';

export function automationRoutes(app: Fastify): void {
    const gated = createServerFeatureGatedRouteApp(app, "workflows", process.env);

    registerAutomationActionIndexRoutes(gated);
    registerAutomationEventRoutes(gated, undefined, app);
    registerAutomationActionRoutes(app);
    registerAutomationSessionSendSelectionRoute(app);
    registerHomeMonitorRoutes(gated);
    registerHostedDataViewRoutes(gated);
    registerAutomationConversationRoutes(gated, undefined, app);
    registerAutomationV3Routes(gated, undefined, app);
    registerWorkflowRunStorageRoutes(app);
}
