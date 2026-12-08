-- U2 part A: append the session lifecycle signal enum values. PostgreSQL requires new enum
-- values to be committed before use, so the CHECK that uses them is migration 20261208144501.
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'contextNearLimit';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'usageLimitOrAuthFailed';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'sessionIdle';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'costThresholdReached';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'sessionPrUpdated';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'turnTestsFailed';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'planProposed';
