import {Component,type ReactNode} from "react";

export class LuxnoraBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render() {
    return this.state.failed
      ? <p className="cm-warning" role="status">Luxnoraを表示できません。<button type="button" onClick={()=>this.setState({failed:false})}>再試行</button></p>
      : this.props.children;
  }
}
