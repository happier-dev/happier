import {definePlugin} from '@happier-dev/plugin-sdk';

export const {manifest, activate} = definePlugin({
  id: 'qa.usage-placement-plots',
  version: '0.1.0',
  displayName: 'Usage placement plots',
  runtime: {apiVersion: 1},
  ui: {
    views: [
      {id:'snapshot-chart', container:'widget', target:{kind:'session'}, renderer:'snapshot-body',
        title:'Placement snapshot chart', sizeDeclaration:{sizes:['medium','wide','full'],defaultSize:'medium'},
        inputs:{fields:[{path:'session',title:'Session',widget:'json',required:true,inputType:{hostType:'session'}}]},
        inputSchema:{type:'object',additionalProperties:false,required:['session'],properties:{
          session:{type:'object',additionalProperties:false,required:['serverId','sessionId'],properties:{
            serverId:{type:'string',minLength:1},sessionId:{type:'string',minLength:1},
          }},
        }},sessionInputPath:'session'},

      {id:'panel', container:'appPage', target:{kind:'app'}, renderer:'panel-native', title:'Placement plots'},
      {id:'chart', container:'widget', target:{kind:'app'}, renderer:'panel-native',
        title:'Placement chart', sizeDeclaration:{sizes:['medium','wide','full'],defaultSize:'medium'}},
    ],
    renderers: [
      {id:'snapshot-body', kind:'declarative', root:{
        kind:'chart', style:'bar', rows:[], label:'Placement snapshot readings',
        x:{path:['name'],type:'string'}, y:{path:['count'],type:'number'},
        data:{kind:'value',value:[{name:'Station one',count:731},{name:'Station two',count:29}]},
      }},
      {id:'panel-native',kind:'reactNative',artifact:'panel-native',requiredHostMethods:['context']}],
  },
});
