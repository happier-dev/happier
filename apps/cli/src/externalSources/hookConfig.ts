import path from 'node:path';

export interface HookConfigOptions {
 source: 'claude-code' | 'claude-cowork' | 'codex';
 sourceId?: string;
 bridgePath: string;
 bridgeArgs?: string[];
 root: string;
 platform: NodeJS.Platform;
}
export interface CommandHandler { type:'command'; command:string; args?:string[]; commandWindows?:string; timeout:number; onFailure?:'continue' }
export interface HookConfig { hooks:Record<string,Array<{hooks:CommandHandler[]}>> }
const shellQuote=(text:string):string=>`'${text.replaceAll("'", "'\\''")}'`;
const powershellQuote=(text:string):string=>`'${text.replaceAll("'", "''")}'`;
/** Serialize argv for Windows CreateProcess / CommandLineToArgvW without a shell. */
export function windowsArgumentString(args:string[]):string {
 return args.map(value=>{
  let result='"',slashes=0;
  for(const character of value){
   if(character==='\\'){slashes++;continue;}
   if(character==='"')result+='\\'.repeat(slashes*2+1)+'"';
   else result+='\\'.repeat(slashes)+character;
   slashes=0;
  }
  return result+'\\'.repeat(slashes*2)+'"';
 }).join(' ');
}
function windowsSystemRoot(env:NodeJS.ProcessEnv=process.env):string {
 const root=env.SystemRoot??env.WINDIR??'C:\\Windows';
 if(!path.win32.isAbsolute(root)||/["%&|<>^!\r\n]/.test(root))throw new Error('Invalid Windows system directory');
 return root;
}
/** Node's cmd.exe shell contract: outer command quotes and no argv re-escaping.
 * commandWindows itself remains a shell command, rather than serialized spawn argv.
 */
export function windowsCommandInvocation(commandWindows:string,env:NodeJS.ProcessEnv=process.env):{command:string;args:string[];windowsVerbatimArguments:true} {
 if(typeof commandWindows!=='string'||!commandWindows.trim()||/[\0\r\n]/.test(commandWindows))throw new Error('Invalid Windows hook command');
 return{command:path.win32.join(windowsSystemRoot(env),'System32','cmd.exe'),args:['/d','/s','/c',`"${commandWindows}"`],windowsVerbatimArguments:true};
}
function windowsScript(executable:string,args:string[],metadata:boolean):string {
 // Windows cmd.exe caps a command line at 8191 characters and the script is base64-encoded as
 // UTF-16 (2.67 chars per script char), so this generated script stays deliberately compact.
 const statements=["$ErrorActionPreference='Stop'",'$utf8=[Text.UTF8Encoding]::new($false)','[Console]::InputEncoding=$utf8','[Console]::OutputEncoding=$utf8'];
 if(metadata)statements.push(
  "trap { [Console]::Error.WriteLine('SourcePet: hook transport failed'); exit 1 }",
  '$t=[Text.StringBuilder]::new()',
  '$c=[char[]]::new(4096)',
  '$b=0',
  "while(($n=[Console]::In.Read($c,0,$c.Length)) -gt 0){$b+=$utf8.GetByteCount($c,0,$n);if($b -gt 4194304){throw 'Hook input too large'};$null=$t.Append($c,0,$n)}",
  '$o=ConvertFrom-Json -InputObject $t.ToString()',
  '$m=[ordered]@{}',
  "$f=$o.PSObject.Properties|Where-Object{$_.Name -ceq 'is_interrupt'};if($null -ne $f -and $f.Value -is [bool]){$m['is_interrupt']=$f.Value}",
  "foreach($k in @('session_id','thread_id','hook_event_name','turn_id','agent_id')){$p=$o.PSObject.Properties|Where-Object{$_.Name -ceq $k};if($null -ne $p){$v=$p.Value;if($null -ne $v -and $v -isnot [string]){throw 'Invalid hook metadata'};$l=if($k -eq 'hook_event_name'){128}else{1024};if($v -is [string] -and($utf8.GetByteCount($v) -gt $l -or $v.IndexOf([char]0) -ge 0)){throw 'Invalid hook metadata'};$m[$k]=$v}}",
  "$s=$m['session_id']",
  "if($null -eq $s){$s=$m['thread_id']}",
  "if($m['hook_event_name'] -isnot [string] -or $m['hook_event_name'].Length -eq 0 -or $s -isnot [string] -or $s.Length -eq 0){throw 'Invalid hook metadata'}",
  '$j=ConvertTo-Json -InputObject $m -Compress -Depth 3',
  '$e=[Convert]::ToBase64String($utf8.GetBytes($j))',
  "if($e.Length -gt 8192){throw 'Hook metadata too large'}",
 );
 else statements.push('$payload=[Console]::In.ReadToEnd()');
 statements.push(
  '$info=[Diagnostics.ProcessStartInfo]::new()',
  `$info.FileName=${powershellQuote(executable)}`,
  `$info.Arguments=${powershellQuote(windowsArgumentString(args))}${metadata?"+' --hook-metadata '+$e":''}`,
  '$info.UseShellExecute = $false',
  `$info.RedirectStandardInput=$${metadata?'false':'true'}`,
  '$info.RedirectStandardOutput=$true',
  '$info.RedirectStandardError=$true',
  '$info.StandardOutputEncoding=$utf8',
  '$info.StandardErrorEncoding=$utf8',
  '$child=[Diagnostics.Process]::new()',
  '$child.StartInfo=$info',
  '$null=$child.Start()',
  '$stdout=$child.StandardOutput.ReadToEndAsync()',
  '$stderr=$child.StandardError.ReadToEndAsync()',
 );
 if(!metadata)statements.push('$bytes=$utf8.GetBytes($payload)','$inputStream=$child.StandardInput.BaseStream','$inputStream.Write($bytes,0,$bytes.Length)','$inputStream.Close()');
 statements.push('$child.WaitForExit()','[Console]::Out.Write($stdout.GetAwaiter().GetResult())','[Console]::Error.Write($stderr.GetAwaiter().GetResult())','exit $child.ExitCode');
 return statements.join('; ');
}
/** Generate reviewable config only; this function never changes source settings. */
export function generateHookConfig(options:HookConfigOptions):HookConfig {
 const p=options.platform==='win32'?path.win32:path.posix;
 const sourceId=options.sourceId??options.source;
 const args=[...options.bridgeArgs??[],'hook','--source',sourceId,'--source-kind',options.source,'--root',options.root];
 if(!p.isAbsolute(options.bridgePath)||!p.isAbsolute(options.root)||!sourceId||[options.bridgePath,...args].some(v=>typeof v!=='string'||v.includes('\0')))throw new Error('Absolute executable and state paths are required');
 if(options.platform==='win32'&&options.source!=='codex'&&/\.(cmd|bat)$/i.test(options.bridgePath))throw new Error('Exec-form hooks require a real executable');
 const packedWindows=options.platform==='win32'&&options.bridgeArgs?.includes('--bridge')===true;
 let handler:CommandHandler;
 if(options.source!=='codex'&&!packedWindows) {
  // Non-GUI executables retain the documented direct exec/standard-input form.
  handler={type:'command',command:options.bridgePath,args,timeout:3,onFailure:'continue'};
 } else {
  const script=windowsScript(options.bridgePath,args,packedWindows),encoded=Buffer.from(script,'utf16le').toString('base64');
  const psArgs=['-NoProfile','-NonInteractive','-EncodedCommand',encoded];
  if(options.source!=='codex'){
   const systemRoot=windowsSystemRoot();
   handler={type:'command',command:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),args:psArgs,timeout:3,onFailure:'continue'};
  }else{
   const systemRoot=windowsSystemRoot();
   const powershell=path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
   const windowsCommand=`"${powershell}" ${psArgs.join(' ')}`;
   if(options.platform==='win32'&&windowsCommand.length>8000)throw new Error('Windows hook command exceeds supported command length');
   const command=options.platform==='win32'?windowsCommand:[options.bridgePath,...args].map(shellQuote).join(' ');
   handler={type:'command',command,...options.platform==='win32'?{commandWindows:windowsCommand}:{},timeout:3};
  }
 }
 const events=['UserPromptSubmit','PermissionRequest','PostToolUse','Stop',...options.source==='codex'?['Interrupt']:['StopFailure','PostToolUseFailure','SessionEnd']];
 return {hooks:Object.fromEntries(events.map(event=>[event,[{hooks:[structuredClone(handler)]}]]))};
}
