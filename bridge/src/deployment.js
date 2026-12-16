import {loadConfig,roleUsers,nativeStorage} from './config.js';
const config=loadConfig(process.env.TN_BRIDGE_CONFIG);
export const deployment=Object.freeze({...config,nativeFiles:nativeStorage(config)});
export const {zoomPrimary,teamsPrimary}=roleUsers(config);
