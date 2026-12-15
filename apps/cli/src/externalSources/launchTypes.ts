export interface LaunchProfile {
 appPath?:string;
 appKey?:string;
 /** Legacy confirmation does not authorize precise session opening. */
 sessionKey?:string;
 sessionKeys?:Record<string,string>;
}
export interface ApplicationEvidence {key:string;appPath:string;adapter:string;platform:string}
