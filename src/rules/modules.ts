/**
 * The rules modules this server has, registered under the rules directory each one
 * serves. A campaign whose rules directory isn't listed gets the default module.
 */
import { registerRulesModule } from './registry';
import { createOsricModule } from './osric';
import { createMasksModule } from './masks';

registerRulesModule('osricv3', createOsricModule);
registerRulesModule('masks', createMasksModule);
