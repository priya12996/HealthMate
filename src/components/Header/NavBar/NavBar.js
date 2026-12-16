
import {
  AppBar,
  Box,
  Button,
  Container,
  IconButton,
  Menu,
  MenuItem,
  Toolbar,
  Typography,
} from "@mui/material";
import MenuIcon from "@mui/icons-material/Menu";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import useAuth from "../../../Hooks/useAuth";


// Lightweight EN/Hindi toggle for nav labels. (react-i18next is a dependency
// but i18next core was never wired up; this avoids a build-risky half-setup.
// The choice is persisted and broadcast so other components can follow it.)
const LABELS = {
  en: {
    brand: "Health Care", dark: "Dark Mode", light: "Light Mode",
    login: "Login", register: "Register", logout: "Logout", hi: "Hi",
    pages: ["Home", "Doctors", "Services", "About", "Hospitals", "Appointment"],
  },
  hi: {
    brand: "हेल्थ केयर", dark: "डार्क मोड", light: "लाइट मोड",
    login: "लॉगिन", register: "रजिस्टर", logout: "लॉगआउट", hi: "नमस्ते",
    pages: ["होम", "डॉक्टर", "सेवाएँ", "हमारे बारे में", "अस्पताल", "अपॉइंटमेंट"],
  },
};
const PAGE_PATHS = ["/home", "/doctors", "/services", "/about", "/hospitals", "/appointment"];

const NavBar = () => {
  const { user, logOut } = useAuth();
  const displayName = user?.displayName || user?.email?.split("@")[0];
const [darkMode, setDarkMode] = useState(false);
  const [lang, setLang] = useState(
    () => localStorage.getItem("healthmate-lang") || "en"
  );
  const t = LABELS[lang] || LABELS.en;

  useEffect(() => {
    localStorage.setItem("healthmate-lang", lang);
    window.dispatchEvent(new CustomEvent("healthmate-lang", { detail: lang }));
  }, [lang]);

  const pages = PAGE_PATHS.map((path, i) => ({ name: t.pages[i], path }));

  const [anchorElNav, setAnchorElNav] = useState(null);

  const handleOpenNavMenu = (event) => setAnchorElNav(event.currentTarget);
  const handleCloseNavMenu = () => setAnchorElNav(null);


  return (
    <AppBar position="static" sx={{ bgcolor: darkMode ? "#333" : "primary.main" }}>
      <Container maxWidth="xl">
        <Toolbar disableGutters>
        
          <Typography
            variant="h6"
            noWrap
            component={Link}
            to="/home"
            sx={{
              mr: 2,
              display: { xs: "none", md: "flex" },
              fontFamily: "monospace",
              fontWeight: 700,
              letterSpacing: ".2rem",
              color: "inherit",
              textDecoration: "none",
            }}
          >
            
          </Typography>

     
          <Box sx={{ flexGrow: 1, display: { xs: "flex", md: "none" } }}>
            <IconButton
              size="large"
              aria-label="menu"
              aria-controls="menu-appbar"
              aria-haspopup="true"
              onClick={handleOpenNavMenu}
              color="inherit"
            >
              <MenuIcon />
            </IconButton>
            <Menu
              id="menu-appbar"
              anchorEl={anchorElNav}
              anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
              keepMounted
              transformOrigin={{ vertical: "top", horizontal: "left" }}
              open={Boolean(anchorElNav)}
              onClose={handleCloseNavMenu}
              sx={{ display: { xs: "block", md: "none" } }}
            >
              {pages.map((page) => (
                <MenuItem key={page.name} onClick={handleCloseNavMenu}>
                  <Typography
                    textAlign="center"
                    component={Link}
                    to={page.path}
                    sx={{ textDecoration: "none", color: "inherit" }}
                  >
                    {page.name}
                  </Typography>
                </MenuItem>
              ))}
            </Menu>
          </Box>

    
          <Typography
            variant="h6"
            noWrap
            component={Link}
            to="/home"
            sx={{
              mr: 2,
              display: { xs: "none", md: "flex" },
              flexGrow: 1,
              fontFamily: "monospace",
              fontWeight: 700,
              letterSpacing: ".2rem",
              color: "inherit",
              textDecoration: "none",
            }}
          >
            {t.brand}
          </Typography>
<Button
  onClick={() => setDarkMode(!darkMode)}
  sx={{ ml: 2, border: "1px solid white", color: darkMode ? "white" : "inherit"
 }}
>
  {darkMode ? t.light : t.dark}
</Button>
<Button
  onClick={() => setLang(lang === "en" ? "hi" : "en")}
  sx={{ ml: 2, border: "1px solid white", color: "inherit" }}
  aria-label="Toggle Hindi / English"
>
  {lang === "en" ? "हिंदी" : "English"}
</Button>

          
          <Box sx={{ flexGrow: 1, display: { xs: "none", md: "flex" } }}>
            {pages.map((page) => (
              <Button
                key={page.name}
                component={Link}
                to={page.path}
                onClick={handleCloseNavMenu}
                sx={{ my: 2, color: "white", display: "block" }}
              >
                {page.name}
              </Button>
            ))}
          </Box>

  
          <Box sx={{ flexGrow: 0 }}>
            {user ? (
              <>
                <Typography sx={{ p: "5px" }} color="white" textAlign="center">
                  {t.hi}, {displayName || user?.email || "Guest"}
                </Typography>
                <Button
                  color="inherit"
                  onClick={logOut}
                  sx={{ ml: 2, border: "1px solid white" }}
                >
                  {t.logout}
                </Button>
              </>
            ) : (
              <>
                <Button
                  component={Link}
                  to="/login"
                  color="inherit"
                  sx={{ border: "1px solid white", mr: 1 }}
                >
                  {t.login}
                </Button>
                <Button
                  component={Link}
                  to="/register"
                  color="inherit"
                  sx={{ border: "1px solid white" }}
                >
                  {t.register}
                </Button>
              </>
            )}
          </Box>
        </Toolbar>
      </Container>
    </AppBar>
  );
};

export default NavBar;
