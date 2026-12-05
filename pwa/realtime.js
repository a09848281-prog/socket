export class RealtimeBridge {
  constructor({endpoint,deviceId,credential,onEvent,onState}){this.endpoint=endpoint;this.deviceId=deviceId;this.credential=credential;this.onEvent=onEvent;this.onState=onState;}
  async token(){const r=await fetch(this.endpoint,{method:"POST",redirect:"follow",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({action:"token.issue",deviceId:this.deviceId,credential:this.credential})});const j=await r.json();if(!j.ok)throw Error(j.code);return j.token;}
  async connect(namespace){if(!window.Ably)throw Error("Ably SDK unavailable");const token=await this.token();this.client=new window.Ably.Realtime({token,authCallback:async()=>this.token()});this.client.connection.on(s=>this.onState(s.current));const channel=this.client.channels.get(namespace+".notifications");channel.subscribe(m=>this.onEvent(m.data));this.commands=this.client.channels.get(namespace+".commands");}
  async reply(command){if(!this.commands)throw Error("not_connected");await this.commands.publish("reply.requested",command);}
  close(){this.client?.close();}
}
