import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import App from './App.jsx';
import './styles.css';
class ErrorBoundary extends React.Component {
 state={error:false};
 static getDerivedStateFromError(){return {error:true};}
 render(){return this.state.error?<main className="fatal"><h1>Something interrupted the workspace.</h1><p>Reload to reconnect. Unfinished forms are not submitted automatically.</p><button className="button primary" onClick={()=>location.reload()}>Reload workspace</button></main>:this.props.children;}
}
createRoot(document.getElementById('root')).render(<ErrorBoundary><App/></ErrorBoundary>);
