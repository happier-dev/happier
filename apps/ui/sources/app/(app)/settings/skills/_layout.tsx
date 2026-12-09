import { SkillsSettingsLayout } from '@/components/settings/skills/SkillsSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function SkillsSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={SkillsSettingsLayout} navigator="skills" />;
}
