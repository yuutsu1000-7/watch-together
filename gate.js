// Work in the audio thread so the gate continues when the tab is in the background.
class SpeechGate extends AudioWorkletProcessor {
  constructor(){
    super();
    this.level=0; this.hold=0; this.gain=0;
    this.port.onmessage=e=>{this.level=e.data};
  }
  process(inputs,outputs){
    const src=inputs[0][0],dest=outputs[0][0];
    if(!src) return true;
    const threshold=[0,0.0025,0.008,0.021][this.level];
    let power=0;
    for(const sample of src) power+=sample*sample;
    if(power>=threshold*threshold*src.length) this.hold=sampleRate*.19;
    const open=this.hold>0;
    this.hold-=src.length;
    const goal=open?1:[1,.35,.10,.015][this.level];
    const speed=1/(sampleRate*(open ? .002 : .065));
    for(let i=0;i<src.length;i++){
      this.gain+=(goal-this.gain)*speed;
      dest[i]=src[i]*this.gain;
    }
    return true;
  }
}
registerProcessor('speech-gate',SpeechGate);
